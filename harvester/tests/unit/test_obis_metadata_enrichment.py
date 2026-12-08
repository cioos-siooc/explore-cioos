"""OBISHarvester's end-of-harvest metadata: the CKAN record when there is one,
otherwise the dataset's OBIS metadata converted by cioos-metadata-conversion."""

import os

import pandas as pd
import pytest
from cde_harvester.sources.ckan.create_ckan_obis_link import CKAN_OBIS_COLUMNS
from cde_harvester.sources.obis import harvester as obis_harvester
from cde_harvester.sources.obis.harvester import (
    OBIS_CONVERSION_DUCKDB_THREADS,
    OBIS_SOURCE_URL,
    OBISHarvester,
)
from cioos_metadata_conversion.load_from import obis as obis_conversion

MATCHED = "11111111-1111-4111-8111-111111111111"
UNMATCHED = "22222222-2222-4222-8222-222222222222"

CONVERTED = {
    "eov": ["phytoplanktonBiomassAndDiversity"],
    "abstract": {"en": "An abstract", "fr": "Traduction française actuellement indisponible"},
}


def _metadata(dataset_id):
    return {
        "id": dataset_id,
        "url": f"https://ipt.example.org/ipt/resource?r={dataset_id}",
        "citation": f"Someone (2021): OBIS {dataset_id}.",
    }


def _ckan(*dataset_ids, organizations=("CKAN org",), owner=None):
    return pd.DataFrame(
        [
            {"dataset_id": d, "ckan_id": f"ckan-{d}", "ckan_eovs": ["fishAbundanceAndDistribution"],
             "ckan_organizations": list(organizations), "ckan_owner": owner,
             "ckan_title": "CKAN title", "title_fr": "Titre CKAN",
             "ckan_metadata": {"abstract": {"en": "CKAN abstract"}}}
            for d in dataset_ids
        ],
        columns=CKAN_OBIS_COLUMNS,
    )


@pytest.fixture(autouse=True)
def duckdb_connect(mocker):
    return mocker.patch("duckdb.connect", side_effect=lambda **kwargs: mocker.MagicMock())


@pytest.fixture
def harvester(tmp_path, mocker):
    h = OBISHarvester(limit_dataset_ids=[MATCHED, UNMATCHED], folder=str(tmp_path))
    mocker.patch.object(h, "fetch_dataset_metadata", side_effect=_metadata)
    return h


def _enrich(h):
    datasets = pd.DataFrame(
        [{"dataset_id": d, "title": f"OBIS {d}", "eovs": [], "organizations": ["OBIS institute"]}
         for d in (MATCHED, UNMATCHED)]
    )
    return h._enrich_metadata(datasets).set_index("dataset_id")


def test_ckan_lookup_gets_each_datasets_ipt_url(harvester, mocker):
    get = mocker.patch.object(obis_harvester, "get_ckan_obis_records", return_value=_ckan())
    mocker.patch.object(obis_harvester, "map_obis_to_cioos", return_value=CONVERTED)
    _enrich(harvester)
    get.assert_called_once_with(
        {d: _metadata(d)["url"] for d in (MATCHED, UNMATCHED)}, erddap_url=OBIS_SOURCE_URL,
    )


def test_matched_dataset_takes_ckan_metadata_and_is_not_converted(harvester, mocker):
    mocker.patch.object(obis_harvester, "get_ckan_obis_records", return_value=_ckan(MATCHED))
    convert = mocker.patch.object(obis_harvester, "map_obis_to_cioos", return_value=CONVERTED)
    row = _enrich(harvester).loc[MATCHED]
    assert row["ckan_id"] == f"ckan-{MATCHED}"
    assert row["eovs"] == ["fishAbundanceAndDistribution"]
    assert row["title"] == "CKAN title"
    assert row["title_fr"] == "Titre CKAN"
    assert row["summary"] is None
    assert row["metadata"] == {"abstract": {"en": "CKAN abstract"}}
    convert.assert_called_once_with(_metadata(UNMATCHED))


def test_matched_dataset_takes_ckan_organizations(harvester, mocker):
    mocker.patch.object(obis_harvester, "get_ckan_obis_records", return_value=_ckan(MATCHED))
    mocker.patch.object(obis_harvester, "map_obis_to_cioos", return_value=CONVERTED)
    df = _enrich(harvester)
    assert df.loc[MATCHED, "organizations"] == ["CKAN org"]
    assert df.loc[UNMATCHED, "organizations"] == ["OBIS institute"]


def test_ckan_record_without_organizations_keeps_obis_institutes(harvester, mocker):
    mocker.patch.object(
        obis_harvester, "get_ckan_obis_records", return_value=_ckan(MATCHED, organizations=()),
    )
    mocker.patch.object(obis_harvester, "map_obis_to_cioos", return_value=CONVERTED)
    assert _enrich(harvester).loc[MATCHED, "organizations"] == ["OBIS institute"]


def test_ckan_owner_kept_apart_from_organizations(harvester, mocker):
    mocker.patch.object(
        obis_harvester, "get_ckan_obis_records",
        return_value=_ckan(MATCHED, organizations=(), owner="St. Lawrence Global Observatory (SLGO)"),
    )
    mocker.patch.object(obis_harvester, "map_obis_to_cioos", return_value=CONVERTED)
    df = _enrich(harvester)
    assert df.loc[MATCHED, "organizations"] == ["OBIS institute"]
    assert df.loc[MATCHED, "ckan_owner"] == "St. Lawrence Global Observatory (SLGO)"
    assert pd.isna(df.loc[UNMATCHED, "ckan_owner"])


def test_unmatched_dataset_takes_converted_eovs_and_abstract(harvester, mocker):
    mocker.patch.object(obis_harvester, "get_ckan_obis_records", return_value=_ckan(MATCHED))
    mocker.patch.object(obis_harvester, "map_obis_to_cioos", return_value=CONVERTED)
    row = _enrich(harvester).loc[UNMATCHED]
    assert pd.isna(row["ckan_id"])
    assert row["eovs"] == ["phytoplanktonBiomassAndDiversity"]
    assert row["summary"] == "An abstract"
    assert row["title"] == f"OBIS {UNMATCHED}"
    assert pd.isna(row["title_fr"])
    # The converter's French placeholder is dropped; the citation is OBIS's own.
    assert row["metadata"] == {
        "abstract": {"en": "An abstract"},
        "citation": {"en": f"Someone (2021): OBIS {UNMATCHED}."},
    }


def test_declared_eovs_are_ckan_eovs_else_converted_ones(harvester, mocker):
    # obis_derive_eovs() rebuilds `eovs` from declared_eovs, so both sources
    # must land there.
    mocker.patch.object(obis_harvester, "get_ckan_obis_records", return_value=_ckan(MATCHED))
    mocker.patch.object(obis_harvester, "map_obis_to_cioos", return_value=CONVERTED)
    df = _enrich(harvester)
    assert df.loc[MATCHED, "declared_eovs"] == ["fishAbundanceAndDistribution"]
    assert df.loc[UNMATCHED, "declared_eovs"] == ["phytoplanktonBiomassAndDiversity"]


def test_no_ckan_match_converts_every_dataset(harvester, mocker):
    mocker.patch.object(obis_harvester, "get_ckan_obis_records", return_value=_ckan())
    convert = mocker.patch.object(obis_harvester, "map_obis_to_cioos", return_value=CONVERTED)
    df = _enrich(harvester)
    assert convert.call_count == 2
    assert df["ckan_id"].isna().all()
    assert df["summary"].tolist() == ["An abstract", "An abstract"]


def test_conversion_error_leaves_dataset_unenriched(harvester, mocker, tmp_path):
    mocker.patch.object(obis_harvester, "get_ckan_obis_records", return_value=_ckan())
    mocker.patch.object(obis_harvester, "map_obis_to_cioos", side_effect=RuntimeError("parquet down"))
    df = _enrich(harvester)
    assert df["eovs"].tolist() == [[], []]
    assert df["declared_eovs"].tolist() == [[], []]
    assert df["summary"].isna().all()
    assert df["metadata"].isna().all()
    assert not any(name.endswith("_cioos.json.gz") for name in os.listdir(tmp_path))


def test_conversion_is_cached(harvester, mocker, tmp_path):
    convert = mocker.patch.object(obis_harvester, "map_obis_to_cioos", return_value=CONVERTED)
    assert harvester.convert_metadata(UNMATCHED) == CONVERTED
    assert harvester.convert_metadata(UNMATCHED) == CONVERTED
    convert.assert_called_once()
    assert os.path.isfile(tmp_path / f"{UNMATCHED}_cioos.json.gz")


def test_each_conversion_reads_through_its_own_connection_closed_after(harvester, mocker, duckdb_connect):
    seen = []
    mocker.patch.object(
        obis_harvester, "map_obis_to_cioos",
        side_effect=lambda metadata: seen.append(obis_conversion._DUCKDB_CON) or CONVERTED,
    )
    harvester.convert_metadata(MATCHED)
    harvester.convert_metadata(UNMATCHED)
    assert len({id(con) for con in seen}) == 2
    for con in seen:
        con.close.assert_called_once()
    duckdb_connect.assert_called_with(config={"threads": OBIS_CONVERSION_DUCKDB_THREADS})
    assert obis_conversion._DUCKDB_CON is None


def test_conversion_connection_closed_when_conversion_fails(harvester, mocker, duckdb_connect):
    seen = []

    def fail(metadata):
        seen.append(obis_conversion._DUCKDB_CON)
        raise RuntimeError("parquet down")

    mocker.patch.object(obis_harvester, "map_obis_to_cioos", side_effect=fail)
    assert harvester.convert_metadata(UNMATCHED) is None
    seen[0].close.assert_called_once()
    assert obis_conversion._DUCKDB_CON is None


def test_dataset_row_carries_the_dwca_archive(harvester):
    archive = "https://ipt.example.org/ipt/archive.do?r=qu39"
    row = harvester.build_dataset_row(MATCHED, {"archive": archive}, cells=[])
    assert row.loc[0, "archive_url"] == archive


def test_dataset_row_without_an_archive_stores_null(harvester):
    row = harvester.build_dataset_row(MATCHED, {}, cells=[])
    assert row.loc[0, "archive_url"] is None
