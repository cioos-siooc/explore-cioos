"""Trajectory coverage extraction.

Two outputs: ``extract_track_points`` (the downsampled fixes the database
sweeps through the hex grid — the geometry) and ``extract_day_stats`` (per
trajectory-day counts and depth range — the attributes). Both reduce ON THE
ERDDAP SERVER via orderBy interval grouping; older servers fall back to monthly
chunked downloads reduced in pandas.

The track is swept rather than binned server-side onto a lat/lon grid: a
1/12-degree bin shrinks with latitude in EPSG:3857 while hex rows don't, so
north of ~57N binning left whole hex rows along a track unlit.
"""

import logging

import numpy as np
import pandas as pd
import requests
from requests.exceptions import HTTPError
from shapely.geometry import LineString

from cde_harvester.core.day_sets import bucket_index_to_day, day_bucket_group
from cde_harvester.core.errors import ResponseTooLargeError
from cde_harvester.core.harvest_warnings import (
    DEPTH_RANGE_UNAVAILABLE,
    MAX_ITEMS,
    PROFILE_COUNT_UNAVAILABLE,
    TRAJECTORY_DATA_INCOMPLETE,
    TRAJECTORY_ID_PER_SEGMENT,
)
from cde_harvester.sources.erddap.client import ERDDAP
from cde_harvester.sources.erddap.windows import (
    coverage,
    feature_inventory,
    grouped_query,
    id_constraints,
    time_constraint,
)

logger = logging.getLogger(__name__)

# Plain-Trajectory bucket size comes from the active trajectory-day count so the
# candidate response stays under TRACK_CANDIDATE_BUDGET rows (~27MB). Candidates
# are deliberately oversampled: time buckets are speed-blind (a coarse bucket on
# a fast ferry draws 50km chords across land), so shape comes from the
# Douglas-Peucker pass. The day count, unlike a metadata duration, can't be
# blown up by one corrupt out-of-range timestamp (seen on a C-PROOF glider).
TRACK_DAY_SECONDS = 86400
TRACK_CANDIDATE_BUDGET = 300_000
TRACK_MIN_INTERVAL_SECONDS = 600
TRACK_MAX_INTERVAL_SECONDS = TRACK_DAY_SECONDS
# Raw-download fallback bucket: ~1.5k rows per trajectory-month in memory.
TRACK_FALLBACK_INTERVAL_SECONDS = 1800

# Per-trajectory cap on retained fixes, scaled by active days. The cap also sets
# the RESOLUTION OF THE MAP COVERAGE: the database sweeps segments between fixes
# through the hex grid, so a stride-decimated track under-reports crossed hexes.
# MAX is sized for the worst case in the catalogue, a 20-year ship trajectory.
TRACK_POINTS_PER_ACTIVE_DAY = 50
MIN_TRACK_POINTS_CAP = 1000
MAX_TRACK_POINTS_CAP = 60000
# Keeps a simplified line inside even the narrow reaches of a coastal channel.
TRACK_SIMPLIFY_TOLERANCE_KM = 0.5
KM_PER_DEGREE_LATITUDE = 111.32
# No retained chord exceeds this, so a longer one reliably signals a DATA OUTAGE
# to the render-side gap splitting (web-api /tiles/tracks, frontend
# splitTrackRuns), which then stops drawing it across land.
TRACK_MAX_CHORD_KM = 25


def _day_group(traj_var):
    return day_bucket_group([traj_var] if traj_var else [])


def _bucket_index_to_day(series):
    return bucket_index_to_day(series, ERDDAP.parse_erddap_dates)


def _day_counts(dataset, traj_var):
    """`latitude` is counted because `time` is the group-by column."""
    request_vars = ([traj_var] if traj_var else []) + ["time", "latitude"]
    url = ",".join(request_vars) + requests.utils.quote(
        f'&orderByCount("{_day_group(traj_var)}")'
    )
    df = grouped_query(dataset, url, request_vars[:-1], "sum")
    if df.empty:
        return df
    df = df.rename(columns={"latitude": "n_records"})
    df["day"] = _bucket_index_to_day(df["time"])
    if traj_var:
        df[traj_var] = df[traj_var].astype(str)
    return df.dropna(subset=["day"])


def _constant_depth(dataset):
    """e.g. a ship's fixed intake depth: the per-day depth query would only
    repeat it."""
    try:
        actual_range = dataset.df_variables.loc["depth", "actual_range"]
        lo, hi = (float(v) for v in actual_range.split(","))
    except (KeyError, AttributeError, ValueError):
        return None
    return lo if lo == hi else None


def _day_depths(dataset, traj_var):
    """Two rows per group (min and max); collapsed by the caller."""
    request_vars = ([traj_var] if traj_var else []) + ["time", "depth"]
    url = ",".join(request_vars) + requests.utils.quote(
        f'&orderByMinMax("{_day_group(traj_var)},depth")'
    )
    return grouped_query(dataset, url, request_vars[:-1], "depth")


def _to_days(df, traj_var):
    # erddap_csv_to_df answers ERDDAP's no-data 404 with a column-less frame.
    if df.empty:
        return df
    df = df.dropna(subset=["time"]).copy()
    if not pd.api.types.is_datetime64_any_dtype(df["time"]):
        df["time"] = ERDDAP.parse_erddap_dates(df["time"])
    df = df.dropna(subset=["time"])
    df["day"] = df["time"].dt.floor("D")
    if traj_var:
        df[traj_var] = df[traj_var].astype(str)
    return df


def _iter_raw_chunks(dataset, traj_var, has_depth, since=None, constraint=""):
    """Monthly chunks: a 1Hz glider's year-wide download was ~330MB against the
    200MB response cap. Failed chunks are skipped."""
    request_vars = ([traj_var] if traj_var else []) + ["latitude", "longitude", "time"]
    if has_depth:
        request_vars.append("depth")
    columns = ",".join(request_vars) + constraint

    summaries = vars(dataset).get("summaries")
    if summaries is not None:
        columns += summaries.constraint(since)
    bounds = coverage(dataset)
    if bounds:
        start, end = bounds
        if since is not None:
            start = since.floor("D")
    # Try a small selection of missions together before splitting into months.
    width = end - start if constraint and bounds else pd.DateOffset(months=1)
    remaining = None
    while True:
        if bounds:
            stop = min(start + width, end)
            time_query = time_constraint(start, stop)
        else:
            time_query = ""
        try:
            df = dataset.dataset_tabledap_query(columns + time_query)
        except ResponseTooLargeError:
            if not bounds or (stop - start).days <= 1:
                raise
            width = pd.Timedelta(days=(stop - start).days // 2)
            if remaining is None:
                remaining = 16
            if end - start > width * remaining:
                raise
            continue
        except HTTPError as e:
            dataset.warnings.add(
                TRAJECTORY_DATA_INCOMPLETE,
                "Chunked trajectory download skipped time window(s) after an "
                "HTTP error",
                items=[f"{time_query} ({e})"],
                count=1,
            )
        else:
            if remaining is not None:
                remaining -= 1
            if not df.empty:
                yield df
        if not bounds or stop == end:
            break
        start = stop


def _day_stats_via_chunked_download(dataset, traj_var, has_depth):
    summaries = vars(dataset).get("summaries")
    key = ("raw", traj_var, has_depth)
    since, previous, changed = summaries.entry(key) if summaries else (None, None, False)
    missing = set()
    if previous is not None and summaries.inventory is not None and traj_var:
        current = set(summaries.inventory[traj_var].astype(str))
        old = set(previous[0][traj_var])
        if current != old:
            missing = current - old
            previous = tuple(frame.loc[frame[traj_var].isin(current)] for frame in previous)
            changed = False
    if changed:
        since, previous = None, None

    frames = []
    fixes = []
    if previous is not None:
        frames.append(previous[0])
        fixes.append(previous[1])

    def chunks():
        if previous is None or since < summaries.end:
            for chunk in _iter_raw_chunks(dataset, traj_var, has_depth, since):
                if missing:
                    missing.difference_update(chunk[traj_var].astype(str))
                yield chunk
        if missing:
            filters = id_constraints(dataset, traj_var, sorted(missing))
            constraint = filters[0] if filters and len(filters) == 1 else ""
            constraint += f"&time<={since.isoformat().replace('+00:00', 'Z')}"
            for chunk in _iter_raw_chunks(dataset, traj_var, has_depth, constraint=constraint):
                yield chunk.loc[chunk[traj_var].astype(str).isin(missing)]

    for df in chunks():
        df = _to_days(df, traj_var)
        if df.empty:
            continue
        fixes.append(_first_fix_per_interval(
            df[([traj_var] if traj_var else []) + ["time", "latitude", "longitude"]],
            traj_var, TRACK_FALLBACK_INTERVAL_SECONDS,
        ))
        group_cols = ([traj_var] if traj_var else []) + ["day"]
        agg = {"n_records": ("latitude", "count")}
        if has_depth:
            df["depth"] = pd.to_numeric(df["depth"], errors="coerce")
            agg["depth_min"] = ("depth", "min")
            agg["depth_max"] = ("depth", "max")
        frames.append(df.groupby(group_cols, dropna=False).agg(**agg).reset_index())

    if not frames:
        return pd.DataFrame()

    dataset._fallback_fixes = pd.concat(fixes, ignore_index=True)
    if previous is not None:
        dataset._fallback_fixes = _first_fix_per_interval(
            dataset._fallback_fixes, traj_var, TRACK_FALLBACK_INTERVAL_SECONDS
        )
    merged = pd.concat(frames, ignore_index=True)
    group_cols = ([traj_var] if traj_var else []) + ["day"]
    agg = {"n_records": ("n_records", "sum")}
    if has_depth:
        agg["depth_min"] = ("depth_min", "min")
        agg["depth_max"] = ("depth_max", "max")
    days = merged.groupby(group_cols, dropna=False).agg(**agg).reset_index()
    if summaries is not None and TRAJECTORY_DATA_INCOMPLETE not in dataset.warnings.codes():
        summaries.write(key, (days, dataset._fallback_fixes))
    return days


def _profile_fixes(dataset, traj_var, profile_var):
    """The fix at each profile's first sample, via orderByMin.

    NOT distinct() over (traj, profile, lat, lon): gliders interpolate lat/lon
    per sample, so distinct() returns ~one row per SAMPLE (seen at 255MB against
    the 200MB cap). Cached so extract_day_stats and extract_track_points share
    one request.
    """
    cached = getattr(dataset, "_trajectory_profile_fixes", None)
    if cached is not None:
        return cached
    request_vars = [v for v in (traj_var, profile_var) if v] + [
        "time", "latitude", "longitude",
    ]
    keys = request_vars[:-3]
    group = ",".join(keys)
    url = ",".join(request_vars) + requests.utils.quote(f'&orderByMin("{group},time")')
    df = grouped_query(dataset, url, keys, "first")
    dataset._trajectory_profile_fixes = df
    return df


def _first_fix_per_interval(df, traj_var, interval_seconds):
    """Expects parsed `time`; buckets are epoch-aligned, so TRACK_DAY_SECONDS
    gives UTC-midnight days."""
    df = df.dropna(subset=["latitude", "longitude", "time"]).copy()
    if df.empty:
        return df
    if traj_var:
        df[traj_var] = df[traj_var].astype(str)
    epoch_seconds = df["time"].dt.as_unit("s").astype("int64")
    bucket = (epoch_seconds // interval_seconds) * interval_seconds
    group_cols = ([traj_var] if traj_var else []) + [bucket]
    return (
        df.sort_values("time")
        .groupby(group_cols, dropna=False, group_keys=False)
        .head(1)
    )


def _choose_track_interval_seconds(n_active_groups):
    """Worst-case candidate rows are n_active_groups * (day / interval)."""
    if n_active_groups <= 0:
        return TRACK_MAX_INTERVAL_SECONDS
    raw = (n_active_groups * TRACK_DAY_SECONDS) / TRACK_CANDIDATE_BUDGET
    return int(round(min(max(raw, TRACK_MIN_INTERVAL_SECONDS), TRACK_MAX_INTERVAL_SECONDS)))


def _cap_for_active_days(n_active_days):
    return int(
        min(max(n_active_days * TRACK_POINTS_PER_ACTIVE_DAY, MIN_TRACK_POINTS_CAP),
            MAX_TRACK_POINTS_CAP)
    )


def _simplify_shape(group, tolerance_km=TRACK_SIMPLIFY_TOLERANCE_KM):
    """Longitude is scaled by cos(mean latitude) so one degree-space tolerance
    is roughly isotropic in km."""
    if len(group) < 3:
        return group

    lat = group["latitude"].to_numpy()
    lon = group["longitude"].to_numpy()
    lon_scale = np.cos(np.radians(lat.mean()))
    scaled_lon = lon * lon_scale
    tolerance_deg = tolerance_km / KM_PER_DEGREE_LATITUDE

    line = LineString(np.column_stack([scaled_lon, lat]))
    simplified_coords = list(line.simplify(tolerance_deg, preserve_topology=False).coords)

    # GEOS simplify only drops vertices, so a positional scan recovers the kept
    # rows; a set/isin match would mis-handle repeated identical fixes (a
    # vessel idling at dock).
    kept_positions = []
    j = 0
    n_simplified = len(simplified_coords)
    for i in range(len(group)):
        if j >= n_simplified:
            break
        sx, sy = simplified_coords[j]
        if abs(scaled_lon[i] - sx) < 1e-9 and abs(lat[i] - sy) < 1e-9:
            kept_positions.append(i)
            j += 1
    return group.iloc[kept_positions]


def _haversine_km(lat1, lon1, lat2, lon2):
    p1, p2 = np.radians(lat1), np.radians(lat2)
    dp = p2 - p1
    dl = np.radians(lon2 - lon1)
    a = np.sin(dp / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(dl / 2) ** 2
    return 2 * 6371.0 * np.arcsin(np.sqrt(a))


def _densify_long_chords(group, kept, max_chord_km=TRACK_MAX_CHORD_KM):
    """Re-add candidates DP removed so no retained chord exceeds max_chord_km;
    ``kept`` is an order-preserving row subset of ``group``."""
    if len(kept) < 2:
        return kept
    pos = group.index.get_indexer(kept.index)
    lat = group["latitude"].to_numpy()
    lon = group["longitude"].to_numpy()
    chords = _haversine_km(
        lat[pos[:-1]], lon[pos[:-1]], lat[pos[1:]], lon[pos[1:]]
    )
    out_positions = [pos[0]]
    for a, b, chord in zip(pos[:-1], pos[1:], chords, strict=True):
        if chord > max_chord_km and b - a > 1:
            n_segments = int(np.ceil(chord / max_chord_km))
            inner = np.unique(
                np.linspace(a, b, min(n_segments, b - a) + 1).round().astype(int)
            )[1:-1]
            out_positions.extend(inner.tolist())
        out_positions.append(b)
    return group.iloc[sorted(set(out_positions))]


def _decimate_tracks(points, max_points=None, always_simplify=False):
    """Douglas-Peucker first, then an even stride if DP (deviation-bound, not
    count-bound) still overshoots the cap. Expects points sorted by
    (trajectory_id, time)."""

    def _cap(group):
        cap = max_points
        if cap is None:
            n_active_days = group["time"].dt.floor("D").nunique()
            cap = _cap_for_active_days(n_active_days)
        if len(group) <= cap and not always_simplify:
            return group

        simplified = _simplify_shape(group)
        if len(simplified) > cap:
            n = len(simplified)
            stride = -(-n // cap)
            kept = simplified.iloc[::stride]
            if kept.index[-1] != simplified.index[-1]:
                kept = pd.concat([kept, simplified.iloc[[-1]]])
            simplified = kept
        # Densify LAST so the chord guarantee survives the stride fallback; the
        # cap is soft against it (overshoot <= route length / max chord).
        return _densify_long_chords(group, simplified)

    # _densify_long_chords maps rows positionally and needs a unique index;
    # the fallback path concatenates frames with repeating indices.
    points = points.reset_index(drop=True)
    if points.empty:
        return points
    # Iterated rather than .apply(): pandas 3 drops the grouping column from
    # apply's frames.
    groups = points.groupby("trajectory_id", dropna=False)
    return pd.concat([_cap(group) for _, group in groups], ignore_index=True)


def extract_track_points(dataset, per_profile=False):
    """Assumes extract_day_stats() already ran: it sets the cf_role variables
    and the active trajectory-day count that sizes the bucket."""
    log = dataset.logger
    traj_var = dataset.trajectory_id_variable
    profile_var = dataset.profile_id_variable if per_profile else None

    points = pd.DataFrame()
    try:
        if profile_var:
            points = _profile_fixes(dataset, traj_var, profile_var)
        else:
            # ERDDAP requires the min target as an explicit trailing variable
            # -- omitting it (e.g. orderByMin("traj,time/86400") alone) 404s
            # on every server tested (2.19-2.28), hence the trailing ",time".
            request_vars = ([traj_var] if traj_var else []) + [
                "time", "latitude", "longitude",
            ]
            group_prefix = f"{traj_var}," if traj_var else ""

            def _query_at_interval(interval_seconds):
                url = ",".join(request_vars) + requests.utils.quote(
                    f'&orderByMin("{group_prefix}time/{interval_seconds},time")'
                )
                return grouped_query(dataset, url, [], "append")

            interval = _choose_track_interval_seconds(
                getattr(dataset, "_trajectory_day_count", 0)
            )
            try:
                points = _query_at_interval(interval)
            except (HTTPError, ResponseTooLargeError):
                if interval == TRACK_DAY_SECONDS:
                    raise
                # A fine bucket is the expensive query; daily fixes still
                # draw a usable track.
                interval = TRACK_DAY_SECONDS
                points = _query_at_interval(interval)
            if not points.empty:
                points["time"] = ERDDAP.parse_erddap_dates(points["time"])
                points = _first_fix_per_interval(points, traj_var, interval)
    except (HTTPError, ResponseTooLargeError):
        log.warning(
            "Server-side track-point grouping failed for %s; falling back to "
            "chunked download + local daily downsample", dataset.id,
        )
        points = pd.DataFrame()

    if points.empty and "_fallback_fixes" in vars(dataset):
        points = dataset._fallback_fixes
    elif points.empty:
        _day_stats_via_chunked_download(dataset, traj_var, has_depth=False)
        points = vars(dataset).get("_fallback_fixes", pd.DataFrame())

    if points.empty:
        log.warning("No track points found for %s", dataset.id)
        return pd.DataFrame()

    if not pd.api.types.is_datetime64_any_dtype(points["time"]):
        points["time"] = ERDDAP.parse_erddap_dates(points["time"])
    points["latitude"] = pd.to_numeric(points["latitude"], errors="coerce")
    points["longitude"] = pd.to_numeric(points["longitude"], errors="coerce")
    points = points.dropna(subset=["time", "latitude", "longitude"])
    # Also drops Argo's 99.999 / 999.999 bad-position sentinels.
    points = points.query(
        "latitude > -90 and latitude < 90 and longitude >= -180 and longitude <= 180"
    ).copy()
    if points.empty:
        log.warning("No valid track points remain for %s", dataset.id)
        return points

    points = points.rename(columns={traj_var: "trajectory_id"} if traj_var else {})
    if "trajectory_id" not in points:
        points["trajectory_id"] = ""
    points["trajectory_id"] = points["trajectory_id"].astype(str)
    if profile_var and profile_var in points:
        points = points.rename(columns={profile_var: "profile_id"})
        points["profile_id"] = points["profile_id"].astype(str)
    else:
        points["profile_id"] = None

    points = points.sort_values(["trajectory_id", "time"])
    # The UNIQUE key is (erddap_url, dataset_id, trajectory_id, time): two
    # profiles reported at an identical timestamp collapse to one fix.
    points = points.drop_duplicates(subset=["trajectory_id", "time"], keep="first")
    points = _decimate_tracks(points, always_simplify=not profile_var)

    points["dataset_id"] = dataset.id
    points["erddap_url"] = dataset.erddap_url
    points = points[
        ["erddap_url", "dataset_id", "trajectory_id", "profile_id",
         "time", "latitude", "longitude"]
    ]

    log.info(
        "Extracted %d track points across %d trajectories for %s",
        len(points), points["trajectory_id"].nunique(), dataset.id,
    )
    return points


def _warn_if_per_segment_ids(dataset, days, traj_var):
    """More ids than days, most within a single day: the cf_role points at a
    per-dive/profile counter (C-PROOF gliders on cioosatlantic use
    profile_id), so one deployment is split into hundreds of trajectories."""
    n_traj = days["trajectory_id"].nunique()
    n_days = days["day"].nunique()
    median_days = days.groupby("trajectory_id").size().median()
    if n_traj > n_days and median_days <= 1:
        first_ids = days.sort_values("day", kind="stable")["trajectory_id"].unique()
        dataset.warnings.add(
            TRAJECTORY_ID_PER_SEGMENT,
            f"cf_role=trajectory_id variable '{traj_var}' gives {n_traj} "
            f"trajectories over {n_days} days (median {median_days:g} day "
            "each); likely a per-dive/profile id, not a deployment id",
            items=list(first_ids[:MAX_ITEMS]),
            count=n_traj,
        )


def extract_day_stats(dataset, count_profiles=False):
    """Deliberately position-free: the database joins track points by day."""
    log = dataset.logger

    # Not the profile pipeline's distinct(lat/lon): one row per GPS fix here.
    df_variables = dataset.df_variables
    profile_variables = (
        df_variables.set_index("cf_role", drop=False)
        .query('cf_role != ""')[["cf_role", "name"]]["name"]
        .to_dict()
    )
    dataset.profile_variables = profile_variables
    dataset.profile_variable_list = sorted(profile_variables.values())
    dataset.timeseries_id_variable = profile_variables.get("timeseries_id")
    dataset.profile_id_variable = profile_variables.get("profile_id")
    dataset.trajectory_id_variable = profile_variables.get("trajectory_id")

    traj_var = dataset.trajectory_id_variable
    profile_var = dataset.profile_id_variable
    has_depth = "depth" in dataset.variables_list

    summaries = vars(dataset).get("summaries")
    if (
        traj_var and summaries is not None and summaries.store is not None
        and summaries.incremental and traj_var in dataset.subset_variables()
    ):
        # Only feeds the incremental cache; without it the harvest is a full scan.
        try:
            feature_inventory(dataset, [traj_var], [traj_var])
        except (HTTPError, ResponseTooLargeError):
            log.warning("Trajectory ID listing failed for %s", dataset.id, exc_info=True)

    if not traj_var:
        log.warning("No cf_role=trajectory_id variable; treating dataset as one trajectory")

    group_cols = ([traj_var] if traj_var else []) + ["day"]

    try:
        days = _day_counts(dataset, traj_var)
        if not days.empty:
            days["n_records"] = pd.to_numeric(days["n_records"], errors="coerce")
            days = (
                days.groupby(group_cols, dropna=False)
                .agg(n_records=("n_records", "sum"))
                .reset_index()
            )
    except (HTTPError, ResponseTooLargeError) as error:
        response = getattr(error, "response", None)
        if response is not None and response.status_code in (408, 504, 522, 524):
            raise
        log.warning(
            "Server-side day grouping failed for %s; falling back to "
            "chunked download + local reduction", dataset.id,
        )
        days = pd.DataFrame()

    constant_depth = _constant_depth(dataset) if has_depth else None
    if days.empty:
        days = _day_stats_via_chunked_download(dataset, traj_var, has_depth)
    elif constant_depth is not None:
        days["depth_min"] = constant_depth
        days["depth_max"] = constant_depth
    elif has_depth:
        # Best-effort: a too-large depth query must not fail the dataset.
        try:
            depths = _to_days(_day_depths(dataset, traj_var), traj_var)
        except (HTTPError, ResponseTooLargeError) as e:
            dataset.warnings.add(
                DEPTH_RANGE_UNAVAILABLE,
                f"Per-day depth range query failed ({type(e).__name__}: {e}); "
                "days kept at depth 0",
            )
            depths = None
        if depths is not None and depths.empty:
            dataset.warnings.add(
                DEPTH_RANGE_UNAVAILABLE,
                "Per-day depth range query returned no values (all-NaN depth?); "
                "days kept at depth 0",
            )
        if depths is not None and not depths.empty:
            depths["depth"] = pd.to_numeric(depths["depth"], errors="coerce")
            depths = (
                depths.groupby(group_cols, dropna=False)
                .agg(depth_min=("depth", "min"), depth_max=("depth", "max"))
                .reset_index()
            )
            days = days.merge(depths, on=group_cols, how="left")

    if days.empty:
        log.warning("No trajectory days found for %s", dataset.id)
        dataset.no_features_reason = (
            "No trajectory days found: no record has a parseable time"
        )
        return days

    # Read by get_df() (n_profiles = missions) and extract_track_points.
    dataset.profile_ids = (
        days[[traj_var]].drop_duplicates() if traj_var
        else pd.DataFrame({"trajectory_id": [""]})
    )
    dataset._trajectory_day_count = len(days)

    # Best-effort: a too-large response here once took out a whole glider
    # dataset in production.
    if count_profiles and profile_var:
        try:
            fixes = _to_days(_profile_fixes(dataset, traj_var, profile_var), traj_var)
        except (HTTPError, ResponseTooLargeError) as e:
            dataset.warnings.add(
                PROFILE_COUNT_UNAVAILABLE,
                f"Per-day profile count failed ({type(e).__name__}: {e}); "
                "days kept without n_profiles",
            )
            fixes = pd.DataFrame()
        if not fixes.empty:
            profile_counts = (
                fixes.groupby(group_cols, dropna=False)
                .agg(n_profiles=(profile_var, "nunique"))
                .reset_index()
            )
            days = days.merge(profile_counts, on=group_cols, how="left")
    if "n_profiles" not in days:
        days["n_profiles"] = 0
    days["n_profiles"] = days["n_profiles"].fillna(0)

    if not has_depth or "depth_min" not in days:
        days["depth_min"] = 0
        days["depth_max"] = 0
    days["depth_min"] = days["depth_min"].fillna(0)
    days["depth_max"] = days["depth_max"].fillna(0)

    days = days.rename(columns={traj_var: "trajectory_id"} if traj_var else {})
    if "trajectory_id" not in days:
        days["trajectory_id"] = ""
    days["trajectory_id"] = days["trajectory_id"].astype(str)
    days["dataset_id"] = dataset.id
    days["erddap_url"] = dataset.erddap_url
    days = days.dropna(subset=["day"])
    if traj_var:
        _warn_if_per_segment_ids(dataset, days, traj_var)

    log.info(
        "Extracted %d trajectory days across %d trajectories for %s",
        len(days), days["trajectory_id"].nunique(), dataset.id,
    )
    return days[
        ["erddap_url", "dataset_id", "trajectory_id", "day",
         "n_records", "n_profiles", "depth_min", "depth_max"]
    ]
