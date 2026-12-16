"""Unit tests for cde_harvester.sources.erddap.client; requests.Session is patched."""

from unittest.mock import MagicMock, patch

import pandas as pd
import pytest
import requests
from cde_harvester.sources.erddap import client
from conftest import (
    ERDDAP_ALL_DATASETS_CSV,
    ERDDAP_INFO_CSV,
    ERDDAP_URL,
    MockResponse,
    MockStreamingResponse,
)


def _make_erddap(all_datasets_csv=ERDDAP_ALL_DATASETS_CSV):
    """Create an ERDDAP instance with a mocked session.get."""
    with patch("cde_harvester.sources.erddap.client.requests") as mock_requests:
        mock_session = MagicMock()
        mock_requests.Session.return_value = mock_session
        mock_session.get.return_value = MockResponse(
            text=all_datasets_csv, url=ERDDAP_URL + "/tabledap/allDatasets.csv"
        )
        from cde_harvester.sources.erddap.client import ERDDAP
        erddap = ERDDAP(ERDDAP_URL, cache_requests=False)
        erddap.session = mock_session
        # harvest() populates the dataset list via get_all_datasets(); mirror it.
        erddap.df_all_datasets = erddap.get_all_datasets()
    return erddap


class TestERDDAPInit:
    def test_url_is_stored(self):
        erddap = _make_erddap()
        assert erddap.url == ERDDAP_URL

    def test_domain_extracted_from_url(self):
        erddap = _make_erddap()
        assert erddap.domain == "test.erddap.com"

    def test_get_all_datasets_returns_dataframe(self):
        erddap = _make_erddap()
        assert isinstance(erddap.df_all_datasets, pd.DataFrame)

    def test_get_all_datasets_has_expected_columns(self):
        erddap = _make_erddap()
        assert "datasetID" in erddap.df_all_datasets.columns
        assert "cdm_data_type" in erddap.df_all_datasets.columns

    def test_get_all_datasets_skips_units_rows(self):
        """Rows at index 1 and 2 (units + type rows) must be dropped."""
        erddap = _make_erddap()
        ids = erddap.df_all_datasets["datasetID"].tolist()
        assert "(String)" not in ids
        assert "test_timeseries_001" in ids

    def test_empty_response_gives_empty_dataframe(self):
        empty_csv = "datasetID,cdm_data_type\n(String),(String)\n,\n"
        with patch("cde_harvester.sources.erddap.client.requests") as mock_requests:
            mock_session = MagicMock()
            mock_requests.Session.return_value = mock_session
            mock_session.get.return_value = MockResponse(
                text=empty_csv, url=ERDDAP_URL + "/tabledap/allDatasets.csv"
            )
            from cde_harvester.sources.erddap.client import ERDDAP
            erddap = ERDDAP(ERDDAP_URL, cache_requests=False)
            erddap.df_all_datasets = erddap.get_all_datasets()
        assert erddap.df_all_datasets.empty


class TestErddapCsvToDf:
    def test_200_response_returns_dataframe(self):
        erddap = _make_erddap()
        erddap.session.get.return_value = MockResponse(
            text=ERDDAP_INFO_CSV, url=ERDDAP_URL + "/info/ds/index.csv"
        )
        df = erddap.erddap_csv_to_df("/info/test/index.csv", skiprows=[])
        assert isinstance(df, pd.DataFrame)
        assert not df.empty

    def test_404_returns_empty_dataframe(self):
        erddap = _make_erddap()
        erddap.session.get.return_value = MockResponse(
            text="Not found", status_code=404,
            url=ERDDAP_URL + "/tabledap/missing.csv"
        )
        df = erddap.erddap_csv_to_df("/tabledap/missing.csv")
        assert df.empty

    def test_500_no_matching_results_returns_empty(self):
        erddap = _make_erddap()
        erddap.session.get.return_value = MockResponse(
            text="Your query produced no matching results",
            status_code=500,
            url=ERDDAP_URL + "/tabledap/ds.csv"
        )
        df = erddap.erddap_csv_to_df("/tabledap/ds.csv")
        assert df.empty

    def test_500_other_error_raises(self):
        erddap = _make_erddap()
        erddap.session.get.return_value = MockResponse(
            text="Internal Server Error", status_code=500,
            url=ERDDAP_URL + "/tabledap/ds.csv"
        )
        with pytest.raises(requests.exceptions.HTTPError):
            erddap.erddap_csv_to_df("/tabledap/ds.csv")

    def test_query_errors_are_inspected_without_automatic_retries(self):
        session = client._build_retry_session()
        retries = session.get_adapter(ERDDAP_URL).max_retries
        assert not retries.is_retry("GET", 500)
        assert retries.is_retry("GET", 503)

    def test_504_is_not_retried_immediately(self):
        from cde_harvester.sources.erddap.client import _RETRY_STATUSES
        assert 504 not in _RETRY_STATUSES

    def test_504_records_the_dataset_for_a_deferred_retry(self):
        erddap = _make_erddap()
        erddap.session.get.return_value = MockResponse(
            text="Gateway Time-out", status_code=504,
            url=ERDDAP_URL + "/tabledap/ds.csv"
        )
        dataset = MagicMock(id="ds", erddap_url=ERDDAP_URL, queried_urls=[])
        with pytest.raises(requests.exceptions.HTTPError):
            erddap.erddap_csv_to_df("/tabledap/ds.csv", dataset=dataset)
        assert list(erddap.gateway_timeouts) == ["ds"]
        assert dataset.warnings.add.call_args.args[0] == "ERDDAP_TIMEOUT"

    @pytest.mark.parametrize("server_limit", [True, False])
    def test_limit_warning_identifies_who_stopped_the_request(self, monkeypatch, server_limit):
        erddap = _make_erddap()
        monkeypatch.setattr(client, "MAX_RESPONSE_SIZE", 10)
        erddap.session.get.return_value = MockResponse(
            text="You are requesting too much data." if server_limit else "x" * 11,
            status_code=500 if server_limit else 200,
        )
        dataset = MagicMock(id="ds", erddap_url=ERDDAP_URL, queried_urls=[])
        with pytest.raises(client.ResponseTooLargeError):
            erddap.erddap_csv_to_df("/tabledap/ds.csv", dataset=dataset)
        expected = "ERDDAP_QUERY_LIMIT" if server_limit else "EXPLORER_RESPONSE_LIMIT"
        assert dataset.warnings.add.call_args.args[0] == expected

    def test_response_too_large_raises(self):
        erddap = _make_erddap()
        from cde_harvester.sources.erddap.client import MAX_RESPONSE_SIZE
        mock_resp = MockStreamingResponse(
            total_bytes=int(MAX_RESPONSE_SIZE) * 4, url=ERDDAP_URL
        )
        erddap.session.get.return_value = mock_resp
        from cde_harvester.core.errors import ResponseTooLargeError
        with pytest.raises(ResponseTooLargeError):
            erddap.erddap_csv_to_df("/tabledap/ds.csv")

    def test_oversize_response_is_abandoned_mid_download(self):
        """The cap must be enforced while the body streams in, so a server
        offering four times the cap is never pulled down in full."""
        erddap = _make_erddap()
        from cde_harvester.core.errors import ResponseTooLargeError
        from cde_harvester.sources.erddap.client import MAX_RESPONSE_SIZE
        mock_resp = MockStreamingResponse(
            total_bytes=int(MAX_RESPONSE_SIZE) * 4, url=ERDDAP_URL
        )
        erddap.session.get.return_value = mock_resp

        with pytest.raises(ResponseTooLargeError):
            erddap.erddap_csv_to_df("/tabledap/ds.csv")

        # Stopped as soon as the cap was crossed: at most one chunk past it.
        assert mock_resp.bytes_produced <= MAX_RESPONSE_SIZE + 1024 * 1024
        assert mock_resp.closed

    def test_streamed_body_decodes_like_response_text(self):
        """Non-ASCII must survive the stream exactly as requests' .text gave it
        (encoding="unicode_escape" would turn UTF-8 accents into mojibake)."""
        erddap = _make_erddap()
        csv = "dataset_id,title\n(String),(String)\nds1,Bouée Côtière\n"
        erddap.session.get.return_value = MockResponse(
            text=csv, url=ERDDAP_URL + "/info/ds/index.csv"
        )
        df = erddap.erddap_csv_to_df("/info/ds/index.csv")
        assert df["title"].iloc[0] == "Bouée Côtière"


class TestParseErddapDate:
    def test_iso8601_string(self):
        from cde_harvester.sources.erddap.client import ERDDAP
        result = ERDDAP.parse_erddap_date("2020-06-15T00:00:00Z")
        assert result.year == 2020
        assert result.month == 6

    def test_large_epoch_is_not_timestamp(self):
        """Values like 1577836800.0 do NOT start with '1.' so treated as ISO."""
        from cde_harvester.sources.erddap.client import ERDDAP
        # A scientific-notation epoch starting with "1." IS a timestamp
        result = ERDDAP.parse_erddap_date("1.5E9")
        assert pd.notna(result)

    def test_invalid_string_returns_nat(self):
        from cde_harvester.sources.erddap.client import ERDDAP
        result = ERDDAP.parse_erddap_date("not-a-date")
        assert pd.isna(result)


class TestCroissantVersionGate:
    CROISSANT = '{"distribution": [{"@type": "cr:FileObject", "name": "a.nc"}]}'

    def _erddap_with(self, version_text):
        erddap = _make_erddap()
        erddap.session.get.reset_mock()
        erddap.session.get.side_effect = lambda url, **kw: MockResponse(
            text=version_text if url.endswith("/version") else self.CROISSANT
        )
        return erddap

    def _requested(self, erddap):
        return [c.args[0] for c in erddap.session.get.call_args_list]

    def test_old_erddap_skips_croissant_request(self):
        from cde_harvester.core.errors import HASH_CROISSANT_UNSUPPORTED
        erddap = self._erddap_with("ERDDAP_version=2.25\n")
        assert erddap.get_croissant_fingerprint(ERDDAP_URL, "ds1") == (
            None, False, HASH_CROISSANT_UNSUPPORTED
        )
        assert not any(u.endswith(".croissant") for u in self._requested(erddap))

    def test_version_is_fetched_once_per_server(self):
        erddap = self._erddap_with("ERDDAP_version=2.25\n")
        erddap.get_croissant_fingerprint(ERDDAP_URL, "ds1")
        erddap.get_croissant_fingerprint(ERDDAP_URL, "ds2")
        assert self._requested(erddap) == [ERDDAP_URL + "/version"]

    @pytest.mark.parametrize("version_text", ["ERDDAP_version=2.28\n", "garbage"])
    def test_supported_or_unknown_version_fetches_croissant(self, version_text):
        erddap = self._erddap_with(version_text)
        digest, has_files, reason = erddap.get_croissant_fingerprint(ERDDAP_URL, "ds1")
        assert digest and has_files and reason is None

    def test_unescaped_backslash_is_tolerated(self):
        erddap = self._erddap_with("ERDDAP_version=2.31\n")
        self.CROISSANT = (
            r'{"description": "GPRMC\.EWHEM", "name": "a\\.b \"q\" é",'
            r' "distribution": [{"@type": "cr:FileObject", "name": "a.nc"}]}'
        )
        digest, has_files, reason = erddap.get_croissant_fingerprint(ERDDAP_URL, "ds1")
        assert digest and has_files and reason is None
        assert client._loads_croissant(self.CROISSANT)["description"] == r"GPRMC\.EWHEM"
        assert client._loads_croissant(self.CROISSANT)["name"] == r'a\.b "q" é'

    def test_harvest_version_bump_changes_the_hash(self, monkeypatch):
        erddap = self._erddap_with("ERDDAP_version=2.28\n")
        before, _, _ = erddap.get_croissant_fingerprint(ERDDAP_URL, "ds1")
        monkeypatch.setattr(client, "HARVEST_VERSION", client.HARVEST_VERSION + 1)
        after, _, _ = erddap.get_croissant_fingerprint(ERDDAP_URL, "ds1")
        assert before != after


class TestMovedServerFingerprint:
    def test_hash_survives_the_move(self):
        def doc(host):
            return {
                "url": "https://erddap.cioosatlantic.ca/erddap/tabledap/ds1.html",
                "distribution": [{"@type": "cr:FileObject",
                                  "contentUrl": f"https://{host}/erddap/files/ds1.manifest"}],
            }
        assert client._croissant_digest(doc("erddap.cioosatlantic.ca")) == client._croissant_digest(
            doc("cioosatlantic.ca")
        )


class TestDatabaseBackedFingerprint:
    """No file list: only a finished deployment's Croissant is trusted."""

    def _fingerprint(self, croissant):
        erddap = _make_erddap()
        erddap.session.get.side_effect = lambda url, **kw: MockResponse(
            text="ERDDAP_version=2.31\n" if url.endswith("/version") else croissant
        )
        return erddap.get_croissant_fingerprint(ERDDAP_URL, "ds1")

    def test_closed_temporal_coverage_is_reliable(self):
        digest, reliable, reason = self._fingerprint(
            '{"temporalCoverage": "2021-05-28T21:45:00Z/2022-11-25T19:45:00Z"}'
        )
        assert digest and reliable and reason is None

    def _on_day(self, monkeypatch, day):
        monkeypatch.setattr(client.time, "time", lambda: day * 86400)

    def test_hash_rolls_over_once_per_refresh_period(self, monkeypatch):
        croissant = '{"temporalCoverage": "2021-05-28T21:45:00Z/2022-11-25T19:45:00Z"}'
        hashes = set()
        for day in range(1_000, 1_000 + client.DB_REFRESH_DAYS):
            self._on_day(monkeypatch, day)
            hashes.add(self._fingerprint(croissant)[0])
        assert len(hashes) == 2

    def test_a_day_refreshes_only_some_datasets(self, monkeypatch):
        ids = [f"profile_{i}" for i in range(300)]
        self._on_day(monkeypatch, 1_000)
        before = [client._refresh_period(i) for i in ids]
        self._on_day(monkeypatch, 1_001)
        rolled = sum(a != client._refresh_period(i) for a, i in zip(before, ids, strict=True))
        assert 0 < rolled < len(ids) / 5

    @pytest.mark.parametrize("croissant", [
        "{}",
        '{"temporalCoverage": "2021-05-28T21:45:00Z/.."}',
        '{"temporalCoverage": "2021-05-28T21:45:00Z"}',
    ])
    def test_ongoing_or_unknown_coverage_is_not_hashed(self, croissant):
        from cde_harvester.core.errors import HASH_NO_FILE_LIST
        assert self._fingerprint(croissant) == (None, False, HASH_NO_FILE_LIST)


class TestRequestCache:
    @pytest.fixture
    def erddap(self, tmp_path, monkeypatch):
        monkeypatch.chdir(tmp_path)
        with patch("cde_harvester.sources.erddap.client.requests.Session") as session_cls:
            session_cls.return_value = MagicMock()
            erddap = client.ERDDAP(ERDDAP_URL, cache_requests=True)
        erddap.session.get.side_effect = lambda url, **_: MockResponse(
            text=ERDDAP_INFO_CSV, url=url
        )
        yield erddap
        erddap.cache.close()

    def test_repeated_query_is_served_from_disk(self, erddap):
        first = erddap.erddap_csv_to_df("/info/ds/index.csv", skiprows=[])
        second = erddap.erddap_csv_to_df("/info/ds/index.csv", skiprows=[])
        assert erddap.session.get.call_count == 1
        pd.testing.assert_frame_equal(first, second)

    def test_all_datasets_listing_is_never_cached(self, erddap):
        erddap.session.get.side_effect = lambda url, **_: MockResponse(
            text=ERDDAP_ALL_DATASETS_CSV, url=url
        )
        erddap.get_all_datasets()
        erddap.get_all_datasets()
        assert erddap.session.get.call_count == 2

    def test_error_responses_are_not_cached(self, erddap):
        erddap.session.get.side_effect = lambda url, **_: MockResponse(
            text="Your query produced no matching results", status_code=500, url=url
        )
        erddap.erddap_csv_to_df("/tabledap/ds.csv?time")
        erddap.erddap_csv_to_df("/tabledap/ds.csv?time")
        assert erddap.session.get.call_count == 2

    def test_expired_entry_is_fetched_again(self, erddap, monkeypatch):
        monkeypatch.setattr(client, "CACHE_TTL_SECONDS", -1)
        erddap.erddap_csv_to_df("/info/ds/index.csv", skiprows=[])
        erddap.erddap_csv_to_df("/info/ds/index.csv", skiprows=[])
        assert erddap.session.get.call_count == 2
