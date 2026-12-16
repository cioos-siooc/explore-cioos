"""Unit tests for Dataset; mock_erddap_server serves the info fixture, so the
get_metadata() call in __init__ makes no HTTP request."""

import pandas as pd
import pytest
from cde_harvester.core.errors import EmptyVariableError
from conftest import (
    DATASET_ID,
    ERDDAP_INFO_CSV,
    ERDDAP_INFO_NO_EOVS_CSV,
    ERDDAP_INFO_QC_AND_LOG_CSV,
    ERDDAP_URL,
    mock_erddap_server,  # noqa: F401 — imported for pytest fixture discovery
)


def _make_dataset(server, info_csv=ERDDAP_INFO_CSV):
    """Create a real Dataset object backed by a mock server."""
    from io import StringIO

    server.erddap_csv_to_df.side_effect = lambda url, skiprows=None, dataset=None: (
        pd.read_csv(StringIO(info_csv)).fillna("")
    )
    from cde_harvester.sources.erddap.dataset import Dataset
    return Dataset(server, DATASET_ID)


class TestDatasetMetadataParsing:
    def test_id_stored(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert ds.id == DATASET_ID

    def test_erddap_url_stored(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert ds.erddap_url == ERDDAP_URL

    def test_cdm_data_type_parsed(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert ds.cdm_data_type == "TimeSeries"

    def test_cdm_altitude_proxy_parsed(self, mock_erddap_server):
        info_csv = ERDDAP_INFO_CSV.replace(
            "attribute,NC_GLOBAL,title,",
            "attribute,NC_GLOBAL,cdm_altitude_proxy,,PRES\nattribute,NC_GLOBAL,title,",
        )
        ds = _make_dataset(mock_erddap_server, info_csv=info_csv)
        assert ds.cdm_altitude_proxy == "PRES"

    def test_cdm_altitude_proxy_absent_is_none(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert ds.cdm_altitude_proxy is None

    def test_cdm_altitude_proxy_empty_is_none(self, mock_erddap_server):
        info_csv = ERDDAP_INFO_CSV.replace(
            "attribute,NC_GLOBAL,title,",
            "attribute,NC_GLOBAL,cdm_altitude_proxy,,\nattribute,NC_GLOBAL,title,",
        )
        ds = _make_dataset(mock_erddap_server, info_csv=info_csv)
        assert ds.cdm_altitude_proxy is None

    def test_globals_dict_populated(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert ds.globals["title"] == "Test Temperature Dataset"
        assert ds.globals["institution"] == "Test Institution"

    def test_variables_list_contains_expected_vars(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        for var in ["time", "latitude", "longitude", "depth", "temperature", "station_id"]:
            assert var in ds.variables_list

    def test_df_variables_index_is_variable_names(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert "temperature" in ds.df_variables.index
        assert "station_id" in ds.df_variables.index

    def test_standard_name_attribute_parsed(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert ds.df_variables.loc["temperature"]["standard_name"] == "sea_water_temperature"

    def test_cf_role_attribute_parsed(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert ds.df_variables.loc["station_id"]["cf_role"] == "timeseries_id"

    def test_organization_extracted_from_institution(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert "Test Institution" in ds.organizations

    def test_platform_defaults_to_unknown_when_no_platform_global(self, mock_erddap_server):
        # Our test info CSV has no 'platform' or 'platform_vocabulary' globals
        ds = _make_dataset(mock_erddap_server)
        assert ds.platform == "unknown"

    def test_platform_with_unknown_vocabulary_is_a_warning(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        ds.globals.update(platform="45217", platform_vocabulary="None specified")
        assert ds.get_platform_code() == "unknown"
        [warning] = ds.warnings
        assert warning["code"] == "UNKNOWN_PLATFORM_VOCABULARY"
        assert warning["items"] == ["45217"]

    @pytest.mark.parametrize(
        ("platform", "vocabulary", "label", "category"),
        [
            ("diver", "https://vocab.nerc.ac.uk/collection/L06/current/", "diver", "organism"),
            # Two levels under its category: sub-surface gliders < AUV < submersible.
            ("sub-surface gliders", "L06", "sub-surface gliders", "submersible"),
            ("ice-tethered subsurface profiling float", "L06",
             "Ice-tethered subsurface profiling float", "cryosphere"),
            ("glider", "https://mmisw.org/ont/ioos/platform", "autonomous underwater vehicle", "submersible"),
        ],
    )
    def test_platform_keeps_the_l06_term_and_its_top_level_category(
        self, mock_erddap_server, platform, vocabulary, label, category
    ):
        ds = _make_dataset(mock_erddap_server)
        ds.globals.update(platform=platform, platform_vocabulary=vocabulary)
        ds.platform = ds.get_platform_code()
        ds.profile_ids = pd.DataFrame({"station_id": ["S1"], "latitude": [48.5], "longitude": [-125.0]})
        assert ds.platform == label
        assert ds.get_df()["platform_category"].item() == category


class TestPlottingAttributes:
    """Preview attributes reach df_variables only via CONSIDERED_VARIABLE_ATTRIBUTES."""

    def test_allowlist_covers_the_plotting_attributes(self):
        from cde_harvester.sources.erddap.dataset import (
            CONSIDERED_VARIABLE_ATTRIBUTES,
        )

        for attr in [
            "colorBarPalette",
            "colorBarMinimum",
            "colorBarMaximum",
            "colorBarScale",
            "colorBarContinuous",
            "ioos_category",
            "flag_values",
            "flag_meanings",
            "ancillary_variables",
        ]:
            assert attr in CONSIDERED_VARIABLE_ATTRIBUTES

    def test_colorbar_palette_parsed(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert ds.df_variables.loc["temperature"]["colorBarPalette"] == "KT_thermal"
        assert ds.df_variables.loc["depth"]["colorBarPalette"] == "TopographyDepth"

    def test_colorbar_range_parsed(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        temperature = ds.df_variables.loc["temperature"]
        assert float(temperature["colorBarMinimum"]) == -10.0
        assert float(temperature["colorBarMaximum"]) == 40.0

    def test_colorbar_absent_reads_as_empty_not_missing(self, mock_erddap_server):
        # get_metadata() fillna("")s the pivot, so a variable that declares no
        # palette must be falsy rather than NaN — consumers test truthiness.
        ds = _make_dataset(mock_erddap_server)
        assert ds.df_variables.loc["latitude"]["colorBarPalette"] == ""

    def test_ioos_category_parsed(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert ds.df_variables.loc["temperature"]["ioos_category"] == "Temperature"
        assert ds.df_variables.loc["time"]["ioos_category"] == "Time"

    def test_axis_attribute_parsed(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        axes = {
            name: ds.df_variables.loc[name]["axis"]
            for name in ["time", "latitude", "longitude", "depth"]
        }
        assert axes == {"time": "T", "latitude": "Y", "longitude": "X", "depth": "Z"}

    def test_long_name_and_units_parsed(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        temperature = ds.df_variables.loc["temperature"]
        assert temperature["long_name"] == "Sea Water Temperature"
        assert temperature["units"] == "degree_C"

    def test_colorbar_scale_and_continuity_parsed(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server, info_csv=ERDDAP_INFO_QC_AND_LOG_CSV)
        chlorophyll = ds.df_variables.loc["chlorophyll"]
        assert chlorophyll["colorBarScale"] == "Log"
        assert chlorophyll["colorBarContinuous"] == "false"

    def test_qc_flag_attributes_parsed(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server, info_csv=ERDDAP_INFO_QC_AND_LOG_CSV)
        flag = ds.df_variables.loc["chlorophyll_qc"]
        assert flag["flag_values"] == "1, 2, 3, 4, 9"
        assert "questionable" in flag["flag_meanings"]

    def test_ancillary_variables_links_data_var_to_its_flag(self, mock_erddap_server):
        # This is the signal that lets a plot drop a flag column even when the
        # column name follows no naming convention.
        ds = _make_dataset(mock_erddap_server, info_csv=ERDDAP_INFO_QC_AND_LOG_CSV)
        assert (
            ds.df_variables.loc["chlorophyll"]["ancillary_variables"]
            == "chlorophyll_qc"
        )

    def test_widening_the_allowlist_did_not_change_num_columns(self, mock_erddap_server):
        # num_columns counts df_variables ROWS (variables), not attributes, so
        # adding attributes to the allowlist must not move it.
        ds = _make_dataset(mock_erddap_server)
        assert len(ds.df_variables) == 6

    def test_positive_attribute_parsed(self, mock_erddap_server):
        # A depth axis has to be drawn reversed, and `positive` is the only
        # attribute that says which way is down.
        ds = _make_dataset(mock_erddap_server)
        assert ds.df_variables.loc["depth"]["positive"] == "down"


class TestTableVariables:
    """datasets.table_variables: the per-variable metadata the preview reads."""

    def test_one_entry_per_variable_in_frame_order(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        names = [v["name"] for v in ds.table_variables]
        assert names == ds.df_variables["name"].tolist()

    def test_coordinates_and_id_variables_are_included(self, mock_erddap_server):
        # The preview needs these to choose a shared axis and to keep them out
        # of the panel set, so unlike grid_variables they are NOT filtered out.
        ds = _make_dataset(mock_erddap_server)
        names = [v["name"] for v in ds.table_variables]
        for name in ["time", "latitude", "longitude", "depth", "station_id"]:
            assert name in names

    def test_carries_the_attributes_a_panel_needs(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        temperature = next(
            v for v in ds.table_variables if v["name"] == "temperature"
        )
        assert temperature["long_name"] == "Sea Water Temperature"
        assert temperature["units"] == "degree_C"
        assert temperature["standard_name"] == "sea_water_temperature"
        assert temperature["ioos_category"] == "Temperature"
        assert temperature["colorBarPalette"] == "KT_thermal"
        assert temperature["colorBarMinimum"] == "-10.0"
        assert temperature["colorBarMaximum"] == "40.0"
        assert temperature["type"] == "double"

    def test_absent_attribute_is_none_not_empty_string(self, mock_erddap_server):
        # get_metadata() fillna("")s the pivot; storing "" in jsonb would make
        # "not declared" indistinguishable from "declared empty" and would bloat
        # the column for no reader.
        ds = _make_dataset(mock_erddap_server)
        latitude = next(v for v in ds.table_variables if v["name"] == "latitude")
        assert latitude["colorBarPalette"] is None

    def test_cf_role_and_positive_survive(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        by_name = {v["name"]: v for v in ds.table_variables}
        assert by_name["station_id"]["cf_role"] == "timeseries_id"
        assert by_name["depth"]["positive"] == "down"
        assert by_name["depth"]["axis"] == "Z"

    def test_ancillary_variables_survive_for_flag_exclusion(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server, info_csv=ERDDAP_INFO_QC_AND_LOG_CSV)
        by_name = {v["name"]: v for v in ds.table_variables}
        assert by_name["chlorophyll"]["ancillary_variables"] == "chlorophyll_qc"

    def test_eovs_mark_the_variables_mapped_to_an_eov(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        by_name = {v["name"]: v for v in ds.table_variables}
        assert by_name["temperature"]["eovs"] == ds.get_eov_variables()["temperature"]
        assert by_name["latitude"]["eovs"] == []

    def test_entries_are_json_serialisable(self, mock_erddap_server):
        # It lands in a jsonb column via a Python-repr CSV round trip, so a
        # numpy scalar leaking in here fails far downstream in the loader.
        import json

        ds = _make_dataset(mock_erddap_server)
        assert json.loads(json.dumps(ds.table_variables)) == ds.table_variables

    def test_survives_the_csv_repr_round_trip(self, mock_erddap_server):
        # loading/loader.py reads these back with ast.literal_eval; long_name
        # values contain apostrophes in real data ("latitude de l'observation").
        import ast

        ds = _make_dataset(mock_erddap_server)
        assert ast.literal_eval(repr(ds.table_variables)) == ds.table_variables

    def test_empty_frame_yields_empty_list(self):
        from cde_harvester.core.variables import extract_variables

        assert extract_variables(None) == []


class TestDatasetEOVMapping:
    def test_eovs_populated_when_supported_var_present(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        # sea_water_temperature maps to at least one CDE EOV
        assert len(ds.eovs) > 0

    def test_eovs_empty_when_no_supported_standard_names(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server, info_csv=ERDDAP_INFO_NO_EOVS_CSV)
        assert ds.eovs == []

    def test_modified_standard_name_is_not_an_eov_measurement(self, mock_erddap_server):
        info_csv = ERDDAP_INFO_CSV.replace(
            "sea_water_temperature", "sea_water_temperature status_flag"
        )
        ds = _make_dataset(mock_erddap_server, info_csv=info_csv)
        assert ds.eovs == []
        assert ds.get_eov_variables() == {}

    def test_first_eov_column_set(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        assert ds.first_eov_column == "temperature"


class TestDatasetGetDf:
    def test_get_df_returns_dataframe(self, mock_erddap_server):

        ds = _make_dataset(mock_erddap_server)
        # get_df requires profile_ids to be set; set a minimal value
        ds.profile_ids = pd.DataFrame({"station_id": ["S1"], "latitude": [48.5], "longitude": [-125.0]})
        df = ds.get_df()
        assert isinstance(df, pd.DataFrame)

    def test_get_df_contains_required_columns(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        ds.profile_ids = pd.DataFrame({"station_id": ["S1"], "latitude": [48.5], "longitude": [-125.0]})
        df = ds.get_df()
        required = ["title", "erddap_url", "dataset_id", "cdm_data_type", "platform", "eovs"]
        for col in required:
            assert col in df.columns

    def test_get_df_carries_cdm_altitude_proxy(self, mock_erddap_server):
        ds = _make_dataset(mock_erddap_server)
        ds.profile_ids = pd.DataFrame({"station_id": ["S1"], "latitude": [48.5], "longitude": [-125.0]})
        ds.cdm_altitude_proxy = "PRES"
        assert ds.get_df()["cdm_altitude_proxy"].tolist() == ["PRES"]


class TestGetProfileIds:
    def test_all_missing_cf_role_still_yields_one_row_per_feature(self, mock_erddap_server):
        """ERDDAP drops all-missing rows, so distinct() of a never-filled
        cf_role column is empty; pairing the ids with time in orderByMinMax
        keeps the feature, with its time bounds."""
        from io import StringIO

        def _erddap_csv_to_df(url, skiprows=None, dataset=None):
            if "/info/" in url:
                return pd.read_csv(StringIO(ERDDAP_INFO_CSV)).fillna("")
            if "orderByMinMax" in url:
                return pd.DataFrame({
                    "station_id": [float("nan")] * 2,
                    "time": ["2020-01-01T00:00:00Z", "2021-01-01T00:00:00Z"],
                })
            return pd.DataFrame()

        mock_erddap_server.erddap_csv_to_df.side_effect = _erddap_csv_to_df
        from cde_harvester.sources.erddap.dataset import Dataset
        profile_ids = Dataset(mock_erddap_server, DATASET_ID).get_profile_ids()

        assert list(profile_ids.columns) == ["station_id", "time_min", "time_max"]
        assert len(profile_ids) == 1
        assert profile_ids.loc[0, "time_min"] == "2020-01-01T00:00:00Z"
        assert profile_ids.loc[0, "time_max"] == "2021-01-01T00:00:00Z"

    def test_byte_container_cf_role_is_one_feature_without_a_query(self, mock_erddap_server):
        """seagull-erddap's IOOS `platform` container is a dataless byte: one
        feature per dataset, no full-dataset scan to discover it."""
        from io import StringIO
        info_csv = ERDDAP_INFO_CSV.replace(
            "variable,station_id,,String,", "variable,station_id,,byte,"
        )
        queries = []

        def _erddap_csv_to_df(url, skiprows=None, dataset=None):
            if "/info/" in url:
                return pd.read_csv(StringIO(info_csv)).fillna("")
            queries.append(url)
            return pd.DataFrame()

        mock_erddap_server.erddap_csv_to_df.side_effect = _erddap_csv_to_df
        from cde_harvester.sources.erddap.dataset import Dataset
        profile_ids = Dataset(mock_erddap_server, DATASET_ID).get_profile_ids()

        assert queries == []
        assert list(profile_ids.columns) == ["station_id"]
        assert len(profile_ids) == 1

    def test_timeseries_id_on_time_is_refused_without_a_query(self, mock_erddap_server):
        """distinct() of a timeseries_id on time enumerates every record."""
        from io import StringIO
        info_csv = ERDDAP_INFO_CSV.replace(
            "attribute,station_id,cf_role,,timeseries_id",
            "attribute,time,cf_role,,timeseries_id",
        )
        queries = []

        def _erddap_csv_to_df(url, skiprows=None, dataset=None):
            if "/info/" in url:
                return pd.read_csv(StringIO(info_csv)).fillna("")
            queries.append(url)
            return pd.DataFrame()

        mock_erddap_server.erddap_csv_to_df.side_effect = _erddap_csv_to_df
        from cde_harvester.sources.erddap.dataset import Dataset
        dataset = Dataset(mock_erddap_server, DATASET_ID)

        assert len(dataset.get_profile_ids()) == 0
        assert queries == []
        assert "timeseries_id is on time" in dataset.no_features_reason

    def test_no_cf_role_explains_the_empty_result(self, mock_erddap_server):
        from io import StringIO
        info_csv = "\n".join(
            line for line in ERDDAP_INFO_CSV.splitlines() if "cf_role" not in line
        )
        mock_erddap_server.erddap_csv_to_df.side_effect = (
            lambda url, skiprows=None, dataset=None: pd.read_csv(StringIO(info_csv)).fillna("")
        )
        from cde_harvester.sources.erddap.dataset import Dataset
        dataset = Dataset(mock_erddap_server, DATASET_ID)

        assert len(dataset.get_profile_ids()) == 0
        assert "No variable has a cf_role attribute" in dataset.no_features_reason

    def test_time_profile_id_is_dropped_before_enumerating(self, mock_erddap_server):
        """profile_id on time means one profile per record: only the
        timeseries are enumerated, never the timestamps."""
        from io import StringIO
        info_csv = ERDDAP_INFO_CSV + "attribute,time,cf_role,,profile_id\n"
        queries = []

        def _erddap_csv_to_df(url, skiprows=None, dataset=None):
            if "/info/" in url:
                return pd.read_csv(StringIO(info_csv)).fillna("")
            queries.append(url)
            return pd.DataFrame({"station_id": ["S1", "S1"], "time": ["a", "b"]})

        mock_erddap_server.erddap_csv_to_df.side_effect = _erddap_csv_to_df
        from cde_harvester.sources.erddap.dataset import Dataset
        dataset = Dataset(mock_erddap_server, DATASET_ID)
        dataset.get_profile_ids(collapse_time_profile_ids=True)

        assert dataset.profile_variables == {"timeseries_id": "station_id"}
        assert queries == [f"/tabledap/{DATASET_ID}.csv?station_id&distinct()"]

    def test_identity_never_scans_time_when_distinct_answers(self, mock_erddap_server):
        """The cheap distinct() answers; no orderByMinMax over time, which
        504s on long single-feature sensor streams."""
        from io import StringIO
        queries = []

        def _erddap_csv_to_df(url, skiprows=None, dataset=None):
            if "/info/" in url:
                return pd.read_csv(StringIO(ERDDAP_INFO_CSV)).fillna("")
            queries.append(url)
            return pd.DataFrame({"station_id": ["S1"]})

        mock_erddap_server.erddap_csv_to_df.side_effect = _erddap_csv_to_df
        from cde_harvester.sources.erddap.dataset import Dataset
        profile_ids = Dataset(mock_erddap_server, DATASET_ID).get_profile_ids()

        assert queries == [f"/tabledap/{DATASET_ID}.csv?station_id&distinct()"]
        assert list(profile_ids.columns) == ["station_id"]

    def test_subset_variables_are_served_from_the_subset_table(self, mock_erddap_server):
        """cf_role ids listed in subsetVariables: one distinct(), which ERDDAP
        answers from its subset table, carrying the subset lat/lon."""
        from io import StringIO
        info_csv = (
            ERDDAP_INFO_CSV
            + 'attribute,NC_GLOBAL,subsetVariables,String,"station_id, latitude, longitude"\n'
        )
        queries = []

        def _erddap_csv_to_df(url, skiprows=None, dataset=None):
            if "/info/" in url:
                return pd.read_csv(StringIO(info_csv)).fillna("")
            queries.append(url)
            return pd.DataFrame(
                {"station_id": ["S1"], "latitude": [48.5], "longitude": [-125.0]}
            )

        mock_erddap_server.erddap_csv_to_df.side_effect = _erddap_csv_to_df
        from cde_harvester.sources.erddap.dataset import Dataset
        profile_ids = Dataset(mock_erddap_server, DATASET_ID).get_profile_ids()

        assert queries == [
            f"/tabledap/{DATASET_ID}.csv?station_id,latitude,longitude&distinct()"
        ]
        assert list(profile_ids.columns) == ["station_id", "latitude", "longitude"]

    def test_empty_subset_distinct_falls_back_to_the_time_scan(self, mock_erddap_server):
        """An all-missing id empties the subset distinct() too; the time scan
        still recovers the feature."""
        from io import StringIO
        info_csv = (
            ERDDAP_INFO_CSV
            + "attribute,NC_GLOBAL,subsetVariables,String,station_id\n"
        )

        def _erddap_csv_to_df(url, skiprows=None, dataset=None):
            if "/info/" in url:
                return pd.read_csv(StringIO(info_csv)).fillna("")
            if "orderByMinMax" in url:
                return pd.DataFrame({
                    "station_id": [float("nan")] * 2,
                    "time": ["2020-01-01T00:00:00Z", "2021-01-01T00:00:00Z"],
                })
            return pd.DataFrame()

        mock_erddap_server.erddap_csv_to_df.side_effect = _erddap_csv_to_df
        from cde_harvester.sources.erddap.dataset import Dataset
        profile_ids = Dataset(mock_erddap_server, DATASET_ID).get_profile_ids()

        assert len(profile_ids) == 1

    def test_never_filled_ids_are_an_error(self, mock_erddap_server):
        from io import StringIO

        def _erddap_csv_to_df(url, skiprows=None, dataset=None):
            if "/info/" in url:
                return pd.read_csv(StringIO(ERDDAP_INFO_CSV)).fillna("")
            return pd.DataFrame()

        mock_erddap_server.erddap_csv_to_df.side_effect = _erddap_csv_to_df
        from cde_harvester.sources.erddap.dataset import Dataset

        with pytest.raises(EmptyVariableError, match="distinct\\(\\) of the cf_role"):
            Dataset(mock_erddap_server, DATASET_ID).get_profile_ids()


class TestGetCount:
    def test_single_profile_count_is_extrapolated_from_30_days(self, mock_erddap_server):
        from io import StringIO

        def _erddap_csv_to_df(url, skiprows=None, dataset=None):
            if "/info/" in url:
                return pd.read_csv(StringIO(ERDDAP_INFO_CSV)).fillna("")
            return pd.DataFrame({"time": [3000]})

        mock_erddap_server.erddap_csv_to_df.side_effect = _erddap_csv_to_df
        from cde_harvester.sources.erddap.dataset import Dataset
        ds = Dataset(mock_erddap_server, DATASET_ID)
        ds.profile_ids = pd.DataFrame({"station_id": ["A"]})

        count = ds.get_count(
            ["time"], ["station_id"],
            pd.Timestamp("2020-01-01", tz="UTC"), pd.Timestamp("2020-07-19", tz="UTC"),
        )

        assert count.loc[0, "time"] == 20000

    def test_oversized_count_is_empty_so_the_caller_can_fall_back(self, mock_erddap_server):
        from io import StringIO

        from cde_harvester.core.errors import ResponseTooLargeError

        def _erddap_csv_to_df(url, skiprows=None, dataset=None):
            if "/info/" in url:
                return pd.read_csv(StringIO(ERDDAP_INFO_CSV)).fillna("")
            raise ResponseTooLargeError("ERDDAP rejected the request as too large")

        mock_erddap_server.erddap_csv_to_df.side_effect = _erddap_csv_to_df
        from cde_harvester.sources.erddap.dataset import Dataset
        ds = Dataset(mock_erddap_server, DATASET_ID)
        ds.profile_ids = pd.DataFrame({"station_id": ["A", "B"]})

        count = ds.get_count(
            ["time"], ["station_id"],
            pd.Timestamp("2020-01-01", tz="UTC"), pd.Timestamp("2020-07-19", tz="UTC"),
        )

        assert count.empty
