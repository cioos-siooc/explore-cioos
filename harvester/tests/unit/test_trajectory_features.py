"""Unit tests for trajectory extraction (dataset_types.trajectory_features)."""

import logging
from unittest.mock import MagicMock
from urllib.parse import unquote

import pandas as pd
import pytest
from cde_harvester.core.errors import ResponseTooLargeError
from cde_harvester.core.harvest_warnings import HarvestWarnings
from cde_harvester.dataset_types import extract_features, get_handler
from cde_harvester.dataset_types.trajectory_features import (
    MAX_TRACK_POINTS_CAP,
    MIN_TRACK_POINTS_CAP,
    TRACK_DAY_SECONDS,
    TRACK_MAX_INTERVAL_SECONDS,
    TRACK_MIN_INTERVAL_SECONDS,
    _cap_for_active_days,
    _choose_track_interval_seconds,
    _decimate_tracks,
    _iter_raw_chunks,
    extract_day_stats,
    extract_track_points,
)
from cde_harvester.loading.loader import (
    prepare_trajectory_days_dataframe,
    prepare_trajectory_points_dataframe,
)
from requests.exceptions import HTTPError

ERDDAP_URL = "https://test.erddap.com/erddap"
DATASET_ID = "test_trajectory_001"


def _day_count_df():
    """orderByCount("traj,time/86400") response as ERDDAP really sends it: the
    group column carries the BUCKET INDEX (day number since the epoch),
    formatted as if it were epoch seconds, and `latitude` carries the count.
    Jan 1 2021 is day 18628, Jan 2 is 18629."""
    return pd.DataFrame({
        "traj_id": ["m1", "m1"],
        "time": ["1970-01-01T05:10:28Z", "1970-01-01T05:10:29Z"],  # 18628, 18629
        "latitude": [500, 300],
    })


def _day_depth_df():
    """orderByMinMax("traj,time/86400,depth"): 2 rows (min,max) per day."""
    return pd.DataFrame({
        "traj_id": ["m1"] * 4,
        "time": [
            "2021-01-01T00:00:00Z", "2021-01-01T00:00:00Z",
            "2021-01-02T00:00:00Z", "2021-01-02T00:00:00Z",
        ],
        "depth": [0.0, 100.0, 5.0, 80.0],
    })


def _per_profile_track_df():
    """orderByMin("traj,prof,time"): one raw fix per profile. Serves both the
    track geometry and the per-day profile count (p1/p2 on Jan 1, p3 on Jan 2).
    """
    return pd.DataFrame({
        "traj_id": ["m1", "m1", "m1"],
        "prof_id": ["p1", "p2", "p3"],
        "time": [
            "2021-01-01T06:00:00Z", "2021-01-01T18:00:00Z", "2021-01-02T06:00:00Z",
        ],
        "latitude": [48.0132, 48.0300, 48.0972],
        "longitude": [-125.0021, -125.0388, -125.0300],
    })


def _per_day_track_df():
    """orderByMin("traj,time/1day,time"): first fix of each day (raw coords)."""
    return pd.DataFrame({
        "traj_id": ["m1", "m1", "m1"],
        "time": [
            "2021-01-01T00:30:00Z", "2021-01-02T00:15:00Z", "2021-01-03T01:00:00Z",
        ],
        "latitude": [48.0132, 48.0451, 48.0972],
        "longitude": [-125.0021, -125.0388, -125.0779],
    })


def build_trajectory_dataset(cdm_data_type="Trajectory", with_depth=True,
                             fail_server_binning=False):
    dataset = MagicMock()
    dataset.id = DATASET_ID
    dataset.erddap_url = ERDDAP_URL
    dataset.cdm_data_type = cdm_data_type
    dataset.logger = logging.getLogger("test")
    dataset.warnings = HarvestWarnings(dataset.logger)
    dataset.globals = {
        "time_coverage_start": "2021-01-01T00:00:00Z",
        "time_coverage_end": "2021-01-20T00:00:00Z",
    }
    dataset.variables_list = ["traj_id", "prof_id", "latitude", "longitude", "time"] + (
        ["depth"] if with_depth else []
    )
    rows = [
        {"name": "traj_id", "cf_role": "trajectory_id"},
    ]
    if cdm_data_type == "TrajectoryProfile":
        rows.append({"name": "prof_id", "cf_role": "profile_id"})
    dataset.df_variables = pd.DataFrame(rows)
    # extract_day_stats caches the per-profile fix frame on the dataset so
    # extract_track_points reuses it; a MagicMock would hand back a Mock.
    dataset._trajectory_profile_fixes = None
    # Active trajectory-day count extract_day_stats leaves for
    # extract_track_points to size its bucket.
    dataset._trajectory_day_count = 3

    binning_error = (
        fail_server_binning if isinstance(fail_server_binning, Exception)
        else HTTPError("500: No operator found in constraint")
    )

    def fake_query(url):
        plain = unquote(url)
        if "orderByMinMax" in plain:
            if fail_server_binning:
                raise binning_error
            return _day_depth_df()
        if "orderByMin(" in plain:
            if fail_server_binning:
                raise binning_error
            if "prof_id" in plain:
                return _per_profile_track_df()
            return _per_day_track_df()
        if "orderByCount" in plain:
            if fail_server_binning:
                raise binning_error
            return _day_count_df()
        # fallback full-column download (chunked): 6 fixes on 6 distinct days.
        # Longitudes zigzag ~1.5km (beyond the DP tolerance) so the shape pass
        # keeps every fix.
        if plain.startswith("traj_id,latitude,longitude,time"):
            n = 6
            return pd.DataFrame({
                "traj_id": ["m1"] * n,
                "latitude": [48.001] * 3 + [48.0823] * 3,
                "longitude": [-125.0 + 0.02 * (i % 2) for i in range(n)],
                "time": [f"2021-01-0{i + 1}T00:00:00Z" for i in range(n)],
                "depth": [1.0, 2.0, 3.0, 4.0, 5.0, 6.0],
            })
        raise AssertionError(f"Unexpected query: {plain}")

    dataset.dataset_tabledap_query = MagicMock(side_effect=fake_query)
    return dataset


class TestDayStatsExtraction:
    def test_one_row_per_day(self):
        days = extract_day_stats(build_trajectory_dataset())
        assert len(days) == 2
        assert set(days["trajectory_id"]) == {"m1"}
        assert set(days["dataset_id"]) == {DATASET_ID}
        assert set(days["erddap_url"]) == {ERDDAP_URL}
        assert list(days.columns) == [
            "erddap_url", "dataset_id", "trajectory_id", "day",
            "n_records", "n_profiles", "depth_min", "depth_max",
        ]

    def test_counts_and_depths(self):
        days = extract_day_stats(build_trajectory_dataset()).sort_values(
            "n_records", ascending=False
        )
        assert days["n_records"].tolist() == [500, 300]
        a = days.iloc[0]
        assert a["depth_min"] == 0.0 and a["depth_max"] == 100.0

    def test_day_buckets_are_utc_midnight(self):
        # The database counts distinct UTC days per hex and joins these rows on
        # that day, so the harvester's buckets must land on the same boundary.
        days = extract_day_stats(build_trajectory_dataset())
        assert (days["day"] == days["day"].dt.floor("D")).all()

    def test_count_group_column_is_decoded_as_a_bucket_index(self):
        # Regression: orderByCount returns the interval's BUCKET INDEX in the
        # grouped column, not its value. Read literally, every row lands on
        # 1970-01-01 and the whole dataset collapses to one day — and reading
        # the equivalent latitude/longitude bin index as a coordinate is what
        # silently zeroed the old per-cell record counts.
        days = extract_day_stats(build_trajectory_dataset()).sort_values("day")
        assert [str(d.date()) for d in days["day"]] == ["2021-01-01", "2021-01-02"]

    def test_real_timestamps_in_the_group_column_still_work(self):
        # Some servers/versions may return the bucket's value instead; the
        # magnitude test has to accept both.
        dataset = build_trajectory_dataset()
        inner = dataset.dataset_tabledap_query.side_effect

        def real_timestamps(url):
            df = inner(url)
            if "orderByCount" in unquote(url):
                df = df.copy()
                df["time"] = ["2021-01-01T00:00:00Z", "2021-01-02T12:00:00Z"]
            return df

        dataset.dataset_tabledap_query = MagicMock(side_effect=real_timestamps)
        days = extract_day_stats(dataset).sort_values("day")
        assert [str(d.date()) for d in days["day"]] == ["2021-01-01", "2021-01-02"]

    def test_no_position_columns(self):
        # Where the platform was comes from trajectory_points; a lat/lon here
        # would be the coarse grid whose hex gaps this design removed.
        days = extract_day_stats(build_trajectory_dataset())
        assert "latitude" not in days and "longitude" not in days

    def test_dataset_attributes_populated(self):
        dataset = build_trajectory_dataset()
        extract_day_stats(dataset)
        assert dataset.trajectory_id_variable == "traj_id"
        assert len(dataset.profile_ids) == 1  # one mission -> datasets.n_profiles

    def test_trajectory_list_comes_from_day_rows_not_distinct(self):
        dataset = build_trajectory_dataset()
        extract_day_stats(dataset)
        urls = [unquote(c.args[0]) for c in dataset.dataset_tabledap_query.call_args_list]
        assert not any("distinct()" in u for u in urls)
        assert dataset.profile_ids["traj_id"].tolist() == ["m1"]

    def test_constant_depth_comes_from_actual_range(self):
        # A ship's fixed intake depth: the per-day depth query would only
        # repeat what the metadata already says.
        dataset = build_trajectory_dataset()
        dataset.df_variables = pd.DataFrame(
            [
                {"name": "traj_id", "cf_role": "trajectory_id", "actual_range": ""},
                {"name": "depth", "cf_role": "", "actual_range": "3.0, 3.0"},
            ]
        ).set_index("name", drop=False)
        days = extract_day_stats(dataset)
        urls = [unquote(c.args[0]) for c in dataset.dataset_tabledap_query.call_args_list]
        assert not any("orderByMinMax" in u for u in urls)
        assert (days["depth_min"] == 3.0).all() and (days["depth_max"] == 3.0).all()

    def test_varying_depth_range_still_queries(self):
        dataset = build_trajectory_dataset()
        dataset.df_variables = pd.DataFrame(
            [
                {"name": "traj_id", "cf_role": "trajectory_id", "actual_range": ""},
                {"name": "depth", "cf_role": "", "actual_range": "0.0, 100.0"},
            ]
        ).set_index("name", drop=False)
        days = extract_day_stats(dataset).sort_values("day")
        assert days["depth_max"].tolist() == [100.0, 80.0]

    def test_dispatch_via_registry(self):
        dataset = build_trajectory_dataset()
        days = extract_features(dataset)
        assert len(days) == 2
        assert get_handler("Trajectory").feature_kind == "trajectory_days"

    def test_depth_query_with_no_rows_keeps_the_days(self):
        # A glider whose depth column is all NaN: ERDDAP answers the per-day
        # depth query with a no-data 404, which arrives as a column-less frame.
        dataset = build_trajectory_dataset()
        inner = dataset.dataset_tabledap_query.side_effect

        def no_depth_rows(url):
            if "orderByMinMax" in unquote(url):
                return pd.DataFrame()
            return inner(url)

        dataset.dataset_tabledap_query = MagicMock(side_effect=no_depth_rows)
        days = extract_day_stats(dataset)
        assert len(days) == 2
        assert days["n_records"].sum() == 800
        assert dataset.warnings.codes() == ["DEPTH_RANGE_UNAVAILABLE"]

    def test_no_depth_variable_fills_zero(self):
        days = extract_day_stats(build_trajectory_dataset(with_depth=False))
        assert (days["depth_min"] == 0).all()
        assert (days["depth_max"] == 0).all()

    def test_no_position_grouping_requested(self):
        # Binning lat/lon onto a grid left hex rows unlit north of ~57N;
        # nothing may group by position.
        dataset = build_trajectory_dataset()
        extract_day_stats(dataset)
        urls = [unquote(c.args[0]) for c in dataset.dataset_tabledap_query.call_args_list]
        assert not any("latitude/" in u or "longitude/" in u for u in urls)


def _dataset_with_day_counts(pairs):
    """`pairs` of (trajectory id, day offset from Jan 1 2021) for the
    orderByCount response; depth is left out so it is the only query."""
    dataset = build_trajectory_dataset(with_depth=False)
    counts = pd.DataFrame({
        "traj_id": [t for t, _ in pairs],
        "time": [
            pd.Timestamp(18628 + d, unit="s").strftime("%Y-%m-%dT%H:%M:%SZ")
            for _, d in pairs
        ],
        "latitude": [10] * len(pairs),
    })
    dataset.dataset_tabledap_query = MagicMock(return_value=counts)
    return dataset


class TestPerSegmentTrajectoryIdWarning:
    def test_many_single_day_ids_warn(self):
        # A glider whose cf_role=trajectory_id is the dive number: 10 dives a day.
        dataset = _dataset_with_day_counts([(f"{i}", i // 10) for i in range(30)])
        extract_day_stats(dataset)
        (warning,) = list(dataset.warnings)
        assert warning["code"] == "TRAJECTORY_ID_PER_SEGMENT"
        assert warning["count"] == 30
        assert warning["items"][:3] == ["0", "1", "2"]
        assert len(warning["items"]) == 20

    def test_single_mission_does_not_warn(self):
        dataset = build_trajectory_dataset()
        extract_day_stats(dataset)
        assert "TRAJECTORY_ID_PER_SEGMENT" not in dataset.warnings.codes()

    def test_concurrent_multi_day_ids_do_not_warn(self):
        # Drifters released together: more ids than days, each lasting 3 days.
        dataset = _dataset_with_day_counts(
            [(f"d{i}", d) for i in range(5) for d in range(3)]
        )
        extract_day_stats(dataset)
        assert not dataset.warnings

    def test_one_id_per_day_does_not_warn(self):
        dataset = _dataset_with_day_counts([(f"day{d}", d) for d in range(5)])
        extract_day_stats(dataset)
        assert not dataset.warnings


class TestTrajectoryProfile:
    def test_profiles_per_day(self):
        dataset = build_trajectory_dataset(cdm_data_type="TrajectoryProfile")
        days = extract_day_stats(dataset, count_profiles=True).sort_values(
            "n_records", ascending=False
        )
        assert days["n_profiles"].tolist() == [2, 1]

    def test_plain_trajectory_has_zero_profiles(self):
        days = extract_day_stats(build_trajectory_dataset())
        assert (days["n_profiles"] == 0).all()

    def test_profile_count_uses_per_profile_query_not_distinct(self):
        # distinct() over (traj, profile, lat, lon) returns ~one row per
        # SAMPLE when position varies within a profile (seen live at 255MB);
        # the count must come from the bounded orderByMin per-profile query.
        dataset = build_trajectory_dataset(cdm_data_type="TrajectoryProfile")
        extract_day_stats(dataset, count_profiles=True)
        urls = [unquote(c.args[0]) for c in dataset.dataset_tabledap_query.call_args_list]
        assert any('orderByMin("traj_id,prof_id,time")' in u for u in urls)
        assert not any("prof_id" in u and "distinct()" in u for u in urls)

    def test_profile_query_issued_once_for_counts_and_track(self):
        # The per-profile fixes are both the profile count and the track
        # geometry; asking ERDDAP twice for the same (potentially large)
        # response is what this cache exists to avoid.
        dataset = build_trajectory_dataset(cdm_data_type="TrajectoryProfile")
        extract_day_stats(dataset, count_profiles=True)
        extract_track_points(dataset, per_profile=True)
        urls = [unquote(c.args[0]) for c in dataset.dataset_tabledap_query.call_args_list]
        assert sum('orderByMin("traj_id,prof_id,time")' in u for u in urls) == 1

    def test_failed_profile_count_keeps_days(self):
        # The per-day profile count is a display enhancement; a too-large
        # response there must not fail a dataset whose days succeeded (this
        # exact failure took out a whole glider dataset in production).

        dataset = build_trajectory_dataset(cdm_data_type="TrajectoryProfile")
        inner = dataset.dataset_tabledap_query.side_effect

        def failing_profile_count(url):
            plain = unquote(url)
            if "orderByMin(" in plain and "prof_id" in plain:
                raise ResponseTooLargeError("Response 254906579 bytes exceeds 200000000")
            return inner(url)

        dataset.dataset_tabledap_query = MagicMock(side_effect=failing_profile_count)
        days = extract_day_stats(dataset, count_profiles=True)
        assert len(days) == 2
        assert (days["n_profiles"] == 0).all()


class TestFallback:
    @pytest.mark.parametrize("incremental", [True, False])
    def test_trajectory_id_listing_only_feeds_the_incremental_cache(self, incremental):
        dataset = build_trajectory_dataset()
        dataset.subset_variables.return_value = {"traj_id"}
        dataset.summaries = MagicMock(store=object(), incremental=incremental, inventory=None)
        dataset.summaries.entry.return_value = (None, None, False)
        dataset.summaries.constraint.return_value = ""
        inner = dataset.dataset_tabledap_query.side_effect

        def failing_listing(url):
            if "distinct()" in unquote(url):
                raise HTTPError("500 Internal Server Error")
            return inner(url)

        dataset.dataset_tabledap_query = MagicMock(side_effect=failing_listing)
        assert len(extract_day_stats(dataset)) == 2
        listed = any(
            "distinct()" in unquote(c.args[0])
            for c in dataset.dataset_tabledap_query.call_args_list
        )
        assert listed == incremental

    def test_gateway_timeout_does_not_start_raw_downloads(self):
        dataset = build_trajectory_dataset()
        dataset.dataset_tabledap_query.side_effect = HTTPError(response=MagicMock(status_code=504))
        with pytest.raises(HTTPError):
            extract_day_stats(dataset)
        dataset.dataset_tabledap_query.assert_called_once()

    def test_no_unbounded_daily_downloads(self):
        dataset = build_trajectory_dataset()
        dataset.globals["time_coverage_end"] = "2022-01-01"
        dataset.dataset_tabledap_query.side_effect = ResponseTooLargeError()
        with pytest.raises(ResponseTooLargeError):
            list(_iter_raw_chunks(dataset, "traj_id", has_depth=True))
        dataset.dataset_tabledap_query.assert_called_once()

    @pytest.mark.parametrize("error", [True, ResponseTooLargeError("too much data")])
    def test_reuses_raw_rows_for_track(self, error):
        dataset = build_trajectory_dataset(fail_server_binning=error)
        extract_day_stats(dataset)
        assert len(extract_track_points(dataset)) == 6
        calls = dataset.dataset_tabledap_query.call_args_list
        assert sum(c.args[0].startswith("traj_id,latitude,longitude,time") for c in calls) == 1

    def test_oversized_month_shrinks_subsequent_windows(self):
        dataset = build_trajectory_dataset()
        frame = pd.DataFrame({"time": ["2021-01-02"]})
        dataset.dataset_tabledap_query.side_effect = [
            ResponseTooLargeError(), frame, pd.DataFrame(),
        ]
        chunks = list(_iter_raw_chunks(dataset, "traj_id", has_depth=True))
        assert len(chunks) == 1
        urls = [c.args[0] for c in dataset.dataset_tabledap_query.call_args_list]
        assert urls[1].endswith("&time>=2021-01-01T00:00:00Z&time<2021-01-11T00:00:00Z")
        assert urls[2].endswith("&time>=2021-01-11T00:00:00Z&time<2021-01-21T00:00:00Z")

    @pytest.mark.parametrize("error", [True, ResponseTooLargeError("too much data")])
    def test_falls_back_to_chunked_download(self, error):
        dataset = build_trajectory_dataset(fail_server_binning=error)
        days = extract_day_stats(dataset)
        # 6 raw fixes on 6 distinct days
        assert len(days) == 6
        assert days["n_records"].sum() == 6

    def test_chunks_by_month_not_year(self):
        # A high-frequency full download can exceed MAX_RESPONSE_SIZE within a
        # year; monthly chunks bound it. Jan 1 -> Mar 15 spans 3 months -> 3 queries.
        dataset = MagicMock()
        dataset.logger = logging.getLogger("test")
        dataset.globals = {
            "time_coverage_start": "2021-01-01T00:00:00Z",
            "time_coverage_end": "2021-03-15T00:00:00Z",
        }
        queries = []
        dataset.dataset_tabledap_query = MagicMock(
            side_effect=lambda url: (queries.append(url), pd.DataFrame())[1]
        )

        list(_iter_raw_chunks(dataset, "traj_id", has_depth=False))

        assert len(queries) == 3


class TestPrepareTrajectoryDaysDataframe:
    def test_dedup_on_unique_key(self):
        df = pd.DataFrame({
            "erddap_url": [ERDDAP_URL] * 2,
            "dataset_id": [DATASET_ID] * 2,
            "trajectory_id": ["m1", "m1"],
            # same day, reported twice (a dataset harvested in two passes)
            "day": ["2021-01-01", "2021-01-01T00:00:00Z"],
            "n_records": [10, 20],
            "n_profiles": [1, 2],
            "depth_min": [5.0, 0.0],
            "depth_max": [50.0, 100.0],
        })
        out = prepare_trajectory_days_dataframe(df)
        assert len(out) == 1
        row = out.iloc[0]
        assert row["n_records"] == 30
        assert row["n_profiles"] == 3
        assert row["depth_min"] == 0.0
        assert row["depth_max"] == 100.0

    def test_time_of_day_does_not_split_a_day(self):
        # The DB column is a DATE and the hex sweep joins on it; a stray
        # time-of-day would make one day look like two.
        df = pd.DataFrame({
            "erddap_url": [ERDDAP_URL] * 2,
            "dataset_id": [DATASET_ID] * 2,
            "trajectory_id": ["m1", "m1"],
            "day": ["2021-01-01T00:00:00Z", "2021-01-01T13:45:00Z"],
            "n_records": [1, 1],
            "n_profiles": [0, 0],
            "depth_min": [0.0, 0.0],
            "depth_max": [1.0, 1.0],
        })
        assert len(prepare_trajectory_days_dataframe(df)) == 1

    def test_bigint_columns_come_out_int64(self):
        # regression: a merge/fillna upcasts n_records to float64, and
        # Postgres COPY rejects "2.0" for a bigint column
        df = pd.DataFrame({
            "erddap_url": [ERDDAP_URL] * 2,
            "dataset_id": [DATASET_ID] * 2,
            "trajectory_id": ["m1", "m2"],
            "day": ["2021-01-01", "2021-02-01"],
            "n_records": [2.0, float("nan")],
            "n_profiles": [1.0, float("nan")],
            "depth_min": [0.0, 0.0],
            "depth_max": [50.0, 60.0],
        })
        out = prepare_trajectory_days_dataframe(df)
        for col in ("n_records", "n_profiles"):
            assert out[col].dtype == "Int64", col
        assert out.loc[out["trajectory_id"] == "m1", "n_records"].iloc[0] == 2

    def test_null_trajectory_id_becomes_empty_string(self):
        df = pd.DataFrame({
            "erddap_url": [ERDDAP_URL],
            "dataset_id": [DATASET_ID],
            "trajectory_id": [None],
            "day": ["2021-01-01"],
            "n_records": [10],
            "n_profiles": [0],
            "depth_min": [0.0],
            "depth_max": [50.0],
        })
        out = prepare_trajectory_days_dataframe(df)
        assert out.iloc[0]["trajectory_id"] == ""


def _dataset_for_tracks(cdm_data_type="Trajectory", fail_server_binning=False):
    """Trajectory dataset with the CF-role attrs extract_day_stats would set."""
    dataset = build_trajectory_dataset(
        cdm_data_type=cdm_data_type, fail_server_binning=fail_server_binning
    )
    dataset.trajectory_id_variable = "traj_id"
    dataset.profile_id_variable = (
        "prof_id" if cdm_data_type == "TrajectoryProfile" else None
    )
    return dataset


class TestTrackPointExtraction:
    def test_per_profile_fixes(self):
        ds = _dataset_for_tracks("TrajectoryProfile")
        points = extract_track_points(ds, per_profile=True)
        assert len(points) == 3
        assert points["profile_id"].tolist() == ["p1", "p2", "p3"]
        # raw coordinates, NOT snapped to the cell grid
        assert points["latitude"].tolist() == [48.0132, 48.0300, 48.0972]
        # ordered by time
        assert points["time"].is_monotonic_increasing
        assert set(points["dataset_id"]) == {DATASET_ID}
        assert set(points["erddap_url"]) == {ERDDAP_URL}
        # the request grouped on (traj, profile) with min time
        urls = [unquote(c.args[0]) for c in ds.dataset_tabledap_query.call_args_list]
        assert any('orderByMin("traj_id,prof_id,time")' in u for u in urls)

    def test_per_day_fixes(self):
        ds = _dataset_for_tracks("Trajectory")
        points = extract_track_points(ds, per_profile=False)
        assert len(points) == 3
        assert points["profile_id"].isna().all()
        assert points["time"].is_monotonic_increasing
        urls = [unquote(c.args[0]) for c in ds.dataset_tabledap_query.call_args_list]
        # One query, its bucket sized from the trajectory-day count
        # extract_day_stats found (3 -> clamp(3*86400/300000, 600, 86400),
        # i.e. floored at the 10-minute minimum bucket) — no day-level probe.
        assert urls == ['traj_id,time,latitude,longitude&orderByMin("traj_id,time/600,time")']

    def test_failed_fine_query_retries_daily(self):
        ds = _dataset_for_tracks("Trajectory")
        inner = ds.dataset_tabledap_query.side_effect

        def fine_fails(url):
            if "time/600" in unquote(url):
                raise HTTPError("504 Gateway Time-out")
            return inner(url)

        ds.dataset_tabledap_query = MagicMock(side_effect=fine_fails)
        points = extract_track_points(ds, per_profile=False)
        assert len(points) == 3
        urls = [unquote(c.args[0]) for c in ds.dataset_tabledap_query.call_args_list]
        assert any('orderByMin("traj_id,time/86400,time")' in u for u in urls)

    def test_bucket_sized_from_day_stats(self):
        ds = build_trajectory_dataset()
        extract_day_stats(ds)
        extract_track_points(ds, per_profile=False)
        assert ds._trajectory_day_count == 2
        urls = [unquote(c.args[0]) for c in ds.dataset_tabledap_query.call_args_list]
        assert sum("orderByMin(" in u for u in urls) == 1

    def test_fallback_downsamples_per_day(self):
        # orderByMin raises -> monthly-chunk raw download, reduced locally.
        # The raw fixture has 6 fixes on 6 distinct days -> 6 track points.
        points = extract_track_points(
            _dataset_for_tracks("Trajectory", fail_server_binning=True),
            per_profile=False,
        )
        assert len(points) == 6
        assert points["time"].is_monotonic_increasing

    def test_schema_validates(self):
        from cde_harvester.core.schemas import TrajectoryPointSchema

        points = extract_track_points(
            _dataset_for_tracks("TrajectoryProfile"), per_profile=True
        )
        TrajectoryPointSchema.validate(points)


class TestDecimateTracks:
    def test_under_cap_untouched(self):
        df = pd.DataFrame({
            "trajectory_id": ["m1"] * 10,
            "time": pd.date_range("2021-01-01", periods=10, freq="D"),
        })
        assert len(_decimate_tracks(df, max_points=10)) == 10

    def test_over_cap_keeps_first_last_and_stride(self):
        # A zigzag with a steady longitude trend (baseline chord ~horizontal)
        # and a latitude swing well beyond the DP tolerance on every step, so
        # Douglas-Peucker alone can't reduce it below the cap and the even
        # stride actually has to run.
        n = 100
        df = pd.DataFrame({
            "trajectory_id": ["m1"] * n,
            "time": pd.date_range("2021-01-01", periods=n, freq="D"),
            "latitude": 48.0 + 0.02 * (pd.Series(range(n)) % 2),
            "longitude": -125.0 + 0.01 * pd.Series(range(n)),
        })
        out = _decimate_tracks(df, max_points=10)
        assert len(out) <= 11  # stride keeps ceil(100/10)=10th rows + last
        assert out["time"].iloc[0] == df["time"].iloc[0]
        assert out["time"].iloc[-1] == df["time"].iloc[-1]

    def test_cap_is_per_trajectory(self):
        n = 100
        df = pd.concat([
            pd.DataFrame({
                "trajectory_id": ["m1"] * n,
                "time": pd.date_range("2021-01-01", periods=n, freq="D"),
                "latitude": 48.0 + 0.02 * (pd.Series(range(n)) % 2),
                "longitude": -125.0 + 0.01 * pd.Series(range(n)),
            }),
            pd.DataFrame({
                "trajectory_id": ["m2"] * 5,
                "time": pd.date_range("2021-01-01", periods=5, freq="D"),
            }),
        ])
        out = _decimate_tracks(df, max_points=10)
        assert len(out[out["trajectory_id"] == "m2"]) == 5

    def test_always_simplify_prunes_under_cap(self):
        # The binned plain-Trajectory path oversamples on purpose (speed-blind
        # time buckets), so DP must run even when the count is under the cap:
        # a vessel idling at dock reports the same position for hours -- those
        # collapse to the segment endpoints.
        n = 50
        df = pd.DataFrame({
            "trajectory_id": ["m1"] * n,
            "time": pd.date_range("2021-01-01", periods=n, freq="10min"),
            "latitude": [48.0] * n,
            "longitude": [-125.0] * n,
        })
        out = _decimate_tracks(df, max_points=1000, always_simplify=True)
        assert len(out) == 2  # endpoints only
        # ...but per-profile rows under the cap stay untouched
        assert len(_decimate_tracks(df, max_points=1000)) == n

    def test_long_chords_densified_after_simplify(self):
        # A long straight leg: DP alone would collapse ~500km of colinear
        # fixes to its two endpoints, leaving a chord indistinguishable from
        # a data outage at render time. Densification must re-add enough of
        # the dropped candidates that no chord exceeds TRACK_MAX_CHORD_KM.
        from cde_harvester.dataset_types.trajectory_features import (
            TRACK_MAX_CHORD_KM,
            _haversine_km,
        )
        n = 100
        df = pd.DataFrame({
            "trajectory_id": ["m1"] * n,
            "time": pd.date_range("2021-01-01", periods=n, freq="30min"),
            "latitude": 48.0 + 0.045 * pd.Series(range(n)),  # ~5km steps north
            "longitude": [-125.0] * n,
        })
        out = _decimate_tracks(df, max_points=1000, always_simplify=True)
        assert 2 < len(out) < n
        chords = _haversine_km(
            out["latitude"].to_numpy()[:-1], out["longitude"].to_numpy()[:-1],
            out["latitude"].to_numpy()[1:], out["longitude"].to_numpy()[1:],
        )
        assert chords.max() <= TRACK_MAX_CHORD_KM * 1.2  # rounding slack

    def test_shape_preserving_cap_keeps_corner(self):
        # An "L"-shaped route: 20 fixes east, then 20 fixes north. Douglas-
        # Peucker should represent this exactly with its 3 defining vertices
        # (start, corner, end) -- an even stride at the same cap would land on
        # arbitrary fixes and likely miss the corner, cutting the turn short.
        leg = 20
        lon1 = -125.0 + 0.01 * pd.Series(range(leg))
        lat1 = pd.Series([48.0] * leg)
        corner_lon = lon1.iloc[-1]
        lon2 = pd.Series([corner_lon] * leg)
        lat2 = 48.0 + 0.01 * pd.Series(range(1, leg + 1))
        n = leg * 2
        df = pd.DataFrame({
            "trajectory_id": ["m1"] * n,
            "time": pd.date_range("2021-01-01", periods=n, freq="D"),
            "latitude": pd.concat([lat1, lat2], ignore_index=True),
            "longitude": pd.concat([lon1, lon2], ignore_index=True),
        })
        out = _decimate_tracks(df, max_points=5)
        assert len(out) == 3
        assert any(abs(out["longitude"] - corner_lon) < 1e-9)


class TestChooseTrackIntervalSeconds:
    def test_typical_cadence_scales_between_floor_and_ceiling(self):
        # ~10k active trajectory-days (the multi-vessel OGSL TSG case from
        # the live verification: 3206 vessels) ->
        # clamp(9947*86400/300000, 600, 86400) = 2865s, inside both bounds.
        assert _choose_track_interval_seconds(9947) == 2865
        assert _choose_track_interval_seconds(9947) < TRACK_DAY_SECONDS

    def test_floors_at_minimum_for_short_deployments(self):
        # The ferry case (450 active days) and anything shorter floors at the
        # 10-minute bucket: fine-grained candidates are cheap there, and the
        # Douglas-Peucker pass -- not the bucket -- decides what's kept.
        assert _choose_track_interval_seconds(450) == TRACK_MIN_INTERVAL_SECONDS
        assert _choose_track_interval_seconds(1) == TRACK_MIN_INTERVAL_SECONDS

    def test_ceilings_at_one_day_for_very_long_low_activity_deployments(self):
        # A long-running, near-daily reporter never gets coarser than 1 day.
        assert _choose_track_interval_seconds(500_000) == TRACK_MAX_INTERVAL_SECONDS

    def test_zero_active_days_stays_at_day_level(self):
        assert _choose_track_interval_seconds(0) == TRACK_MAX_INTERVAL_SECONDS

    def test_immune_to_a_single_outlier_active_day(self):
        """A corrupt-timestamp outlier adds one active day, not the years a
        max(time)-min(time) duration would (seen live on a C-PROOF glider)."""
        real_deployment_active_days = 14
        with_one_outlier_day = real_deployment_active_days + 1

        interval_without_outlier = _choose_track_interval_seconds(real_deployment_active_days)
        interval_with_outlier = _choose_track_interval_seconds(with_one_outlier_day)

        # One extra active day nudges the interval by at most a day's worth of
        # bucket-width -- nowhere near TRACK_MAX_INTERVAL_SECONDS, which is
        # what a naive multi-year duration would have forced regardless of
        # the platform's true reporting cadence.
        assert abs(interval_with_outlier - interval_without_outlier) <= TRACK_DAY_SECONDS
        assert interval_with_outlier < TRACK_MAX_INTERVAL_SECONDS


class TestCapForActiveDays:
    def test_floors_at_minimum_for_short_deployments(self):
        assert _cap_for_active_days(1) == MIN_TRACK_POINTS_CAP

    def test_scales_linearly_in_the_middle(self):
        # 44 active days (the misclassified-glider deployment from the live
        # findings report) -> 44*50 = 2200, comfortably inside both bounds.
        assert _cap_for_active_days(44) == 2200

    def test_ceilings_at_maximum_for_long_deployments(self):
        assert _cap_for_active_days(5000) == MAX_TRACK_POINTS_CAP


class TestPrepareTrajectoryPointsDataframe:
    def test_dedupe_and_drop_unusable(self):
        df = pd.DataFrame({
            "erddap_url": [ERDDAP_URL] * 4,
            "dataset_id": [DATASET_ID] * 4,
            "trajectory_id": ["m1", "m1", "m1", None],
            "profile_id": ["p1", "p1-dup", None, "p9"],
            "time": [
                "2021-01-01T00:00:00Z",
                "2021-01-01T00:00:00Z",   # duplicate key -> dropped
                "not-a-date",             # unparseable -> dropped
                "2021-01-02T00:00:00Z",
            ],
            "latitude": [48.0, 48.1, 48.2, 48.3],
            "longitude": [-125.0, -125.1, -125.2, -125.3],
        })
        out = prepare_trajectory_points_dataframe(df)
        assert len(out) == 2
        # first-wins on the duplicate timestamp
        m1 = out[out["trajectory_id"] == "m1"]
        assert m1["profile_id"].tolist() == ["p1"]
        # null trajectory_id normalized to ''
        assert (out["trajectory_id"] == "").sum() == 1

    def test_empty_profile_id_becomes_null(self):
        df = pd.DataFrame({
            "erddap_url": [ERDDAP_URL],
            "dataset_id": [DATASET_ID],
            "trajectory_id": ["m1"],
            "profile_id": [""],
            "time": ["2021-01-01T00:00:00Z"],
            "latitude": [48.0],
            "longitude": [-125.0],
        })
        out = prepare_trajectory_points_dataframe(df)
        assert out["profile_id"].isna().all()
