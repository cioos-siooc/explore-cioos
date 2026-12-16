from unittest.mock import MagicMock
from urllib.parse import unquote

import pandas as pd
import pytest
from cde_harvester.core.errors import ResponseTooLargeError
from cde_harvester.core.harvest_warnings import HarvestWarnings
from cde_harvester.dataset_types.trajectory_features import _day_stats_via_chunked_download
from cde_harvester.sources.erddap.dataset import Dataset
from cde_harvester.sources.erddap.windows import (
    Summaries,
    feature_inventory,
    grouped_query,
    summary_store,
)


@pytest.fixture
def dataset():
    return MagicMock(globals={
        "time_coverage_start": "2020-01-01",
        "time_coverage_end": "2020-01-04",
    })


def test_bounds_merge_repeated_composite_ids(dataset):
    dataset.dataset_tabledap_query.side_effect = [
        ResponseTooLargeError(),
        pd.DataFrame({"station": ["a", "a"], "cast": [1, 1], "depth": [5, 20]}),
        pd.DataFrame({"station": ["a", "a"], "cast": [1, 1], "depth": [1, 10]}),
    ]
    bounds = Dataset.get_max_min(dataset, ["station", "cast", "depth"])
    assert bounds.loc[("a", 1)].to_dict() == {"depth_min": 1, "depth_max": 20}


@pytest.mark.parametrize("operation", ["sum", "distinct"])
def test_merge_window_results(dataset, operation):
    frame = pd.DataFrame({"id": ["a", "b"], "time": [2, 3]})
    dataset.dataset_tabledap_query.side_effect = [ResponseTooLargeError(), frame, frame]
    result = grouped_query(dataset, "query", ["id"], operation)
    assert result.time.tolist() == ([4, 6] if operation == "sum" else [2, 3])


def test_stops_at_one_day(dataset):
    dataset.dataset_tabledap_query.side_effect = ResponseTooLargeError()
    with pytest.raises(ResponseTooLargeError):
        grouped_query(dataset, "query", ["id"], "distinct")
    assert dataset.dataset_tabledap_query.call_count == 3


def test_window_budget_counts_only_returned_windows(dataset):
    dataset.globals["time_coverage_end"] = "2020-03-04"  # 64 days of windows
    failures = [ResponseTooLargeError()] * 4  # full query, then 32, 16 and 8 days
    frames = [pd.DataFrame({"id": ["a"], "time": [1]})] * 16
    dataset.dataset_tabledap_query.side_effect = failures + frames
    result = grouped_query(dataset, "query", ["id"], "sum")
    assert result.time.tolist() == [16]


def test_raises_once_the_remaining_span_needs_over_16_windows(dataset):
    dataset.globals["time_coverage_end"] = "2020-03-04"
    dataset.dataset_tabledap_query.side_effect = ResponseTooLargeError()
    with pytest.raises(ResponseTooLargeError, match="16 time windows"):
        grouped_query(dataset, "query", ["id"], "sum")
    # full query, then 32, 16, 8 and 4 days; 2-day windows would need 32
    assert dataset.dataset_tabledap_query.call_count == 5


def test_no_retry_without_coverage(dataset):
    dataset.globals = {}
    dataset.dataset_tabledap_query.side_effect = ResponseTooLargeError()
    with pytest.raises(ResponseTooLargeError):
        grouped_query(dataset, "query", ["id"], "distinct")
    dataset.dataset_tabledap_query.assert_called_once()


def test_first_fix_per_trajectory_profile_keeps_the_earliest_position(dataset):
    first = pd.DataFrame({"traj": ["a"], "cast": [1], "latitude": [12]})
    second = pd.DataFrame({"traj": ["a", "b"], "cast": [1, 1], "latitude": [11, 25]})
    dataset.dataset_tabledap_query.side_effect = [ResponseTooLargeError(), first, second]
    result = grouped_query(dataset, "query", ["traj", "cast"], "first")
    assert result.latitude.tolist() == [12, 25]


@pytest.fixture
def history(tmp_path, monkeypatch, dataset):
    monkeypatch.chdir(tmp_path)
    dataset.erddap_url = "https://example.org/erddap"
    dataset.id = "stations"
    dataset.variables_list = ["station", "time", "depth"]
    dataset.cdm_data_type = "TimeSeries"
    dataset.content_hash = None
    dataset.warnings = HarvestWarnings(dataset.logger)
    with summary_store() as store:
        dataset.summaries = Summaries(store, dataset, 5, 1, True)
        yield store


def test_incremental_ids_and_counts_survive_worker_restart(dataset, history):
    dataset.dataset_tabledap_query.side_effect = [
        pd.DataFrame({"station": ["old", "active"]}),
        pd.DataFrame({"station": ["old", "active"], "time": [4, 5]}),
        pd.DataFrame({"station": ["active", "new"]}),
        pd.DataFrame({"station": ["active", "new"], "time": [1, 3]}),
    ]

    def harvest():
        ids = grouped_query(dataset, "station&distinct()", ["station"], "distinct")
        counts = grouped_query(dataset, "counts", ["station"], "sum")
        return set(ids.station), counts.set_index("station").time.to_dict()

    harvest()
    dataset.globals["time_coverage_end"] = "2020-01-05"
    with summary_store() as reopened:
        dataset.summaries = Summaries(reopened, dataset, 5, 1, True)
        result = harvest()
        assert result == ({"old", "active", "new"}, {"old": 4, "active": 6, "new": 3})
        assert harvest() == result
    calls = dataset.dataset_tabledap_query.call_args_list
    assert len(calls) == 4
    for call in calls[2:]:
        assert call.args[0].endswith("&time>2020-01-04T00:00:00Z&time<=2020-01-05T00:00:00Z")


@pytest.mark.parametrize("reason", ["forced", "period", "start", "rollback", "version", "hash"])
def test_full_refresh_on_changed_history(dataset, history, reason):
    dataset.summaries.write("ids", pd.DataFrame({"id": [1]}))
    if reason == "start":
        dataset.globals["time_coverage_start"] = "2019-01-01"
    if reason == "rollback":
        dataset.globals["time_coverage_end"] = "2020-01-02"
    if reason == "hash":
        dataset.content_hash = "changed"
    dataset.summaries = Summaries(
        history, dataset, 6 if reason == "version" else 5,
        2 if reason == "period" else 1, reason != "forced",
    )
    dataset.dataset_tabledap_query.return_value = pd.DataFrame({"id": [2]})
    result = grouped_query(dataset, "ids", ["id"], "distinct")
    assert result.id.tolist() == [2]
    dataset.dataset_tabledap_query.assert_called_once_with("ids")


def test_raw_fallback_merges_same_day_without_redownloading_history(dataset, history):
    def rows(times, depth):
        return pd.DataFrame({
            "traj": "mission", "time": times, "depth": depth,
            "latitude": 48, "longitude": -125,
        })

    dataset.dataset_tabledap_query.side_effect = [
        rows(["2020-01-04T00:00:00Z"], [5]),
        rows(["2020-01-04T00:02:00Z", "2020-01-04T01:00:00Z"], [1, 9]),
    ]
    _day_stats_via_chunked_download(dataset, "traj", True)
    dataset.globals["time_coverage_end"] = "2020-01-04T01:00:00Z"
    dataset.summaries = Summaries(history, dataset, 5, 1, True)
    days = _day_stats_via_chunked_download(dataset, "traj", True)
    assert "&time>2020-01-04T00:00:00Z" in dataset.dataset_tabledap_query.call_args.args[0]
    assert days[["n_records", "depth_min", "depth_max"]].values.tolist() == [[3, 1, 9]]
    assert len(dataset._fallback_fixes) == 2


def test_listing_fallback_and_open_coverage(dataset, history):
    dataset.globals = {}
    no_dates = Summaries(history, dataset, 5, 1, True)
    assert no_dates.constraint(None) == ""
    dataset.listing_time_min = "2020-01-01"
    dataset.listing_time_max = "2020-01-05"
    from_listing = Summaries(history, dataset, 5, 1, True)
    assert from_listing.constraint(None) == "&time<=2020-01-05T00:00:00Z"


def test_failed_delta_is_retried_from_the_same_end(dataset, history):
    dataset.summaries.write("ids", pd.DataFrame({"id": ["existing"]}))
    dataset.globals["time_coverage_end"] = "2020-01-10"
    dataset.summaries = Summaries(history, dataset, 5, 1, True)
    dataset.dataset_tabledap_query.side_effect = [TimeoutError(), pd.DataFrame({"id": ["new"]})]
    with pytest.raises(TimeoutError):
        grouped_query(dataset, "ids", ["id"], "distinct")
    ids = grouped_query(dataset, "ids", ["id"], "distinct")
    assert ids.id.tolist() == ["existing", "new"]
    first, second = dataset.dataset_tabledap_query.call_args_list
    assert first == second

@pytest.mark.parametrize("dated", [True, False])
def test_inventory_reconciles_backfills_and_deleted_profiles(dataset, history, dated):
    dataset.cdm_data_type = "Profile"
    dataset.profile_id_variable = "cast"
    dataset.df_variables = pd.DataFrame({"type": ["String"]}, index=["cast"])
    if not dated:
        dataset.globals = {}
    dataset.summaries = Summaries(history, dataset, 6, 1, True)
    dataset.summaries.write("counts", pd.DataFrame({"cast": ["old", "gone"], "time": [5, 9]}))
    dataset.content_hash = "backfilled"
    dataset.summaries = Summaries(history, dataset, 6, 1, True)
    current = pd.DataFrame({"cast": ["old", "a.b", "c-d"]})
    dataset.dataset_tabledap_query.side_effect = [
        current, pd.DataFrame({"cast": ["a.b", "c-d"], "time": [2, 3]}), current,
    ]
    for _ in range(2):
        feature_inventory(dataset, ["cast"], ["cast"])
        rows = grouped_query(dataset, "counts", ["cast"], "sum")
        assert rows.set_index("cast").time.to_dict() == {"old": 5, "a.b": 2, "c-d": 3}
    assert [unquote(c.args[0]) for c in dataset.dataset_tabledap_query.call_args_list] == [
        "cast&distinct()", 'counts&cast=~"(a[.]b|c[-]d)"', "cast&distinct()",
    ]


def test_inventory_matches_composite_station_cast_keys(dataset, history):
    dataset.profile_id_variable = "cast"
    dataset.df_variables = pd.DataFrame({"type": ["int"]}, index=["cast"])
    keys = ["station", "cast"]
    old = pd.DataFrame({"station": ["a"], "cast": [1], "time": [10]})
    dataset.summaries.write("counts", old)
    now = pd.DataFrame({"station": ["a", "b"], "cast": [1, 1], "time": [10, 6]})
    dataset.dataset_tabledap_query.side_effect = [now[keys], now]
    feature_inventory(dataset, keys, keys)
    result = grouped_query(dataset, "counts", keys, "sum")
    assert result.time.tolist() == [10, 6]
    assert dataset.dataset_tabledap_query.call_args.args == ("counts&cast=1",)


@pytest.mark.parametrize("column", ["station", "trajectory"])
def test_inventory_backfill_and_active_updates_do_not_double_count(dataset, history, column):
    dataset.profile_id_variable = None
    dataset.df_variables = pd.DataFrame({"type": ["String"]}, index=[column])
    dataset.summaries.write("counts", pd.DataFrame({column: ["active"], "time": [5]}))
    dataset.globals["time_coverage_end"] = "2020-01-05"
    dataset.summaries = Summaries(history, dataset, 5, 1, True)
    dataset.dataset_tabledap_query.side_effect = [
        pd.DataFrame({column: ["active", "new", "late"]}),
        pd.DataFrame({column: ["active", "new"], "time": [2, 7]}),
        pd.DataFrame({column: ["late"], "time": [20]}),
    ]
    feature_inventory(dataset, [column], [column])
    result = grouped_query(dataset, "counts", [column], "sum")
    assert result.set_index(column).time.to_dict() == {"active": 7, "new": 7, "late": 20}
    inventory, recent, backfill = dataset.dataset_tabledap_query.call_args_list
    assert inventory.args == (f"{column}&distinct()",)
    assert unquote(backfill.args[0]) == f'counts&{column}=~"(late)"'
    assert "&time>2020-01-04T00:00:00Z" in recent.args[0]


def test_raw_fallback_fetches_only_the_missing_mission(dataset, history):
    dataset.df_variables = pd.DataFrame({"type": ["String"]}, index=["traj"])
    dataset.summaries.inventory = pd.DataFrame({"traj": ["old"]})
    old = pd.DataFrame({
        "traj": ["old"], "time": ["2020-01-03T12:00:00Z"],
        "latitude": [48], "longitude": [-125],
    })
    dataset.dataset_tabledap_query.side_effect = [old, old.assign(traj="late")]
    _day_stats_via_chunked_download(dataset, "traj", False)
    dataset.summaries.inventory = pd.DataFrame({"traj": ["old", "late"]})
    days = _day_stats_via_chunked_download(dataset, "traj", False)
    assert set(days.traj) == {"old", "late"}
    assert dataset.dataset_tabledap_query.call_count == 2
    assert '&traj=~"(late)"' in unquote(dataset.dataset_tabledap_query.call_args.args[0])


@pytest.mark.parametrize("column", ["station", "cast", "trajectory"])
def test_recent_ids_need_no_history_request(dataset, history, column):
    dataset.profile_id_variable = "cast" if column == "cast" else None
    dataset.summaries.write("counts", pd.DataFrame({column: ["a"], "time": [5]}))
    dataset.globals["time_coverage_end"] = "2020-01-05"
    dataset.summaries = Summaries(history, dataset, 5, 1, True)
    dataset.summaries.inventory = pd.DataFrame({column: ["a", "b"]})
    dataset.dataset_tabledap_query.return_value = pd.DataFrame({column: ["a", "b"], "time": [2, 3]})
    result = grouped_query(dataset, "counts", [column], "sum")
    assert result.set_index(column).time.to_dict() == {"a": 7, "b": 3}
    dataset.dataset_tabledap_query.assert_called_once_with(
        "counts&time>2020-01-04T00:00:00Z&time<=2020-01-05T00:00:00Z"
    )


def test_raw_fallback_uses_recent_missions_before_backfilling(dataset, history):
    dataset.df_variables = pd.DataFrame({"type": ["String"]}, index=["traj"])
    old = pd.DataFrame({
        "traj": ["old"], "time": ["2020-01-03T12:00:00Z"],
        "latitude": [48], "longitude": [-125],
    })
    dataset.dataset_tabledap_query.side_effect = [
        old, old.assign(traj="recent", time="2020-01-04T12:00:00Z"), old.assign(traj="late"),
    ]
    _day_stats_via_chunked_download(dataset, "traj", False)
    dataset.globals["time_coverage_end"] = "2020-01-05"
    dataset.summaries = Summaries(history, dataset, 5, 1, True)
    dataset.summaries.inventory = pd.DataFrame({"traj": ["old", "recent", "late"]})
    days = _day_stats_via_chunked_download(dataset, "traj", False)
    assert set(days.traj) == {"old", "late", "recent"}
    _, recent, late = dataset.dataset_tabledap_query.call_args_list
    assert "&time>2020-01-04T00:00:00Z" in recent.args[0]
    assert '&traj=~"(late)"' in unquote(late.args[0])
