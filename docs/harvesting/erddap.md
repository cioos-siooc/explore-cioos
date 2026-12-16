# ERDDAP harvest strategy

> **Harvest docs:** [Workflow](workflow.md)
> · **ERDDAP**
> · [OBIS](obis.md)
> · [Downloads](downloads.md)

How the CIOOS Data Explorer harvester reads each ERDDAP `cdm_data_type`. The
[workflow](workflow.md) page shows where this fits: each ERDDAP server
is its own *Harvest Source* run. The datasets it produces are then given their
catalogue titles and organizations by [CKAN](workflow.md#ckan) and
[loaded](workflow.md#loading) into the database.

The goal for every dataset is to answer **what** (variables and EOVs),
**when** (time coverage and the days with data) and **where** (positions and
depth) from cheap metadata and server-side aggregations, without downloading
full record data and without overloading the source server.

**ERDDAP terms used below.** A *tabledap* dataset is a table of records; a
*griddap* dataset is a gridded array. The `cdm_data_type` attribute says how
the records are organized, and the `cf_role` attribute marks the variable that
identifies each **feature** (a station, a cast, a glider deployment). The
`distinct()`, `orderByCount()`, `orderByMinMax()` and `orderByMin()` filters
make ERDDAP do the work on the server. They return one row per group (a
feature, or a feature and a day) with the distinct values, counts,
minimum/maximum, or first row, instead of the records themselves. Adding
`time/86400` to the grouping groups by UTC day.

If the list of feature IDs, per-feature bounds, full per-feature counts,
trajectory-day counts or first fixes per trajectory profile exceed 200 MB
or ERDDAP rejects them as too large, the harvester splits the published time
coverage into consecutive UTC windows. It halves the window on overflow,
down to one day, one request at a time. A query covers at most 16 returned
windows; oversized attempts don't count against that budget. It merges
repeated IDs, extrema and counts locally. Missing coverage, a one-day window
that is still too large, or a span needing more than 16 windows leaves the
query failed. A failed per-feature count, trajectory-day count or track query
then takes its fallback, as for any other error.

Supported types: `TimeSeries`, `Profile`, `TimeSeriesProfile`, `Trajectory`,
`TrajectoryProfile` (tabledap) and `Grid` (griddap). Any other
`cdm_data_type` (e.g. `Point`, `Other`) is skipped with
`CDM_DATA_TYPE_UNSUPPORTED`.

```mermaid
flowchart TD
    list["allDatasets listing<br/>(table + grid)"] --> ids{"dataset_ids configured?"}
    ids -- "yes: keep only those" --> pre
    ids -- no --> pre{"Supported cdm_data_type<br/>and not on skip list?"}
    pre -- no --> skip1["Skip<br/>CDM_DATA_TYPE_UNSUPPORTED / ON_SKIP_LIST"]
    pre -- yes --> croissant{"Incremental run and<br/>Croissant hash unchanged?"}
    croissant -- yes --> unchanged["Skip: UNCHANGED<br/>(1 request)"]
    croissant -- "no / no hash" --> info["info page:<br/>global + variable attributes"]
    info --> compliance{"Compliance checks pass?"}
    compliance -- no --> skip2["Skip with reason code"]
    compliance -- yes --> type{"cdm_data_type"}

    type -- "TimeSeries<br/>Profile<br/>TimeSeriesProfile" --> fids["Feature list:<br/>distinct() over cf_role vars"]
    fids --> ranges["Time / depth / lat-lon ranges:<br/>metadata if single feature,<br/>else orderByMinMax"]
    ranges --> count{"Counting"}
    count -- "time_coverage_resolution set<br/>(multi-day types)" --> resol["Records from span x resolution<br/>(TimeSeriesProfile: 1 sample request)"]
    count -- "TimeSeries,<br/>TimeSeriesProfile" --> perday["orderByCount per feature per day:<br/>days with data, records, EOVs"]
    count -- "Profile, or fallback" --> plain["orderByCount per feature"]
    resol --> profiles[("cde.profiles")]
    perday --> profiles
    plain --> profiles

    type -- "Trajectory<br/>TrajectoryProfile" --> daystats["orderByCount / orderByMinMax<br/>per trajectory per UTC day"]
    daystats --> tdays[("cde.trajectory_days")]
    daystats --> track["Track fixes: orderByMin<br/>(time bucket or per profile)"]
    track --> simplify["Douglas-Peucker simplify,<br/>cap, densify"]
    simplify --> tpoints[("cde.trajectory_points")]
    tdays --> hex["DB sweeps track through hex grid"]
    tpoints --> hex

    type -- Grid --> grid["Extent, dimensions, variables<br/>from metadata only"]
    grid --> datasets[("cde.datasets")]
```

## Every dataset

1. **Listing.** One `allDatasets` request per data structure (`table`,
   `grid`) per server, restricted to public datasets. Its `minTime`/`maxTime`
   are the time coverage stored for tabledap datasets, and the last fallback
   for grids. A single-feature dataset whose time range is open-ended (no
   `maxTime`, e.g. ONC's live deployments) is stored as ongoing up to the
   harvest, so it can count as real-time. If the listing fails, the server yields no datasets and the run
   fails without loading (see [Orchestration](workflow.md#orchestration)).
2. **Pre-filters, no request issued.** When the harvest config sets
   `dataset_ids`, every other dataset is dropped without an attempt record
   (on an incremental load they are then [pruned](workflow.md#loading)).
   Then unsupported `cdm_data_type`, and datasets on the
   `skipped_datasets.json` skip list (keyed by server hostname).
3. **Change detection.** The dataset's Croissant document
   (`/{tabledap|griddap}/{id}.croissant`, ERDDAP 2.28+; older servers are not
   asked) is hashed when it lists source files. On an incremental run an
   unchanged hash ends the dataset here: one request, status `UNCHANGED`.
   Database-backed datasets (no file list) are hashed only when their
   Croissant `temporalCoverage` is closed (`start/end`): a finished
   deployment, whose coverage would move if data were added. That hash also
   rolls over every 30 days (`DB_REFRESH_DAYS`), offset per dataset so the
   refreshes spread across runs, to catch reprocessed values the metadata
   can't show. Ongoing ones publish no coverage and are always re-harvested. Federated datasets are
   followed to their origin server (up to 3 hops). When no hash
   is produced, the reason (`HASH_NO_FILE_LIST`, `HASH_CROISSANT_HTTP_ERROR`,
   `HASH_CROISSANT_UNREADABLE`, `HASH_CROISSANT_UNSUPPORTED`,
   `HASH_FEDERATED_UNRESOLVED`, or `HASH_CKAN_UNAVAILABLE` after a CKAN
   outage) is stored and shown as the dataset's harvest mode on the dashboard.
4. **Metadata.** The dataset `info` page: global attributes and per-variable
   attributes (`standard_name`, `cf_role`, `actual_range`, units). Besides
   driving the steps below, the global attributes are also kept as the
   dataset's [descriptive metadata](#descriptive-metadata). `cdm_altitude_proxy`
   (the column standing in for depth, e.g. `PRES`) is kept in
   `cde.datasets.cdm_altitude_proxy`; the preview plot draws that column
   downward.
5. **Compliance checks** (a failure is a skip, not an error):
   - `cde_ingest=false` global opts the dataset out (`INGEST_FLAG_FALSE`);
   - `time`, `latitude`, `longitude` are required (`MISSING_REQUIRED_VARS`;
     also the result of an empty or missing `info` page). A `Grid` instead
     needs a lat/lon extent: an axis `actual_range`, else numeric ACDD
     `geospatial_lat_min/max` and `geospatial_lon_min/max` globals (see
     [`Grid`](#grid-griddap));
   - at least one `standard_name` must map to a GOOS EOV
     (`NO_SUPPORTED_VARIABLES`);
   - not both `depth` and `altitude` (`DEPTH_AND_ALTITUDE`).

   The failed check's message is stored as the attempt's error message and
   shown on the harvest dataset page, so it says what the publisher should
   change.
6. **Feature extraction** by the type's handler (below). No rows means
   `NO_PROFILES_FOUND`, except when a declared variable (the `cf_role` ids,
   time/depth or lat/lon) comes back with no values at all: that is an
   `EMPTY_VARIABLE` error.

Unchanged datasets are not re-harvested. The loader only bumps their
`verified_at` and keeps their stored rows.

### Incremental feature queries

When an incremental harvest reaches feature extraction, it reuses summaries
from the worker's `harvester_cache/summaries` volume directory (10 GB limit).
It requests the full distinct station and profile ID list, including any
subset-table positions. It also lists trajectory IDs when the server
advertises them in `subsetVariables`; that listing only feeds the cache, so it
is skipped on a full harvest and a failure there does not fail the dataset.
IDs derived from time retain the
time-window strategy. The earlier Croissant skip still applies.

For each cached grouped query, the harvester first reads the interval after
the last processed timestamp through the new coverage end. It compares the
inventory with the combined saved and recent IDs, drops retired IDs and
requests history only for IDs still missing. Station and cast together
identify a profile.
String IDs use up to eight sequential batches of 6,000 encoded characters.
Consecutive integer IDs use a range. Unsafe filters, large batches and
incompatible grouping keys fall back to a complete grouped query.

The raw trajectory fallback also checks recent observations before fetching
older data for missing missions. It stores daily aggregates and reduced
fixes. Without an inventory the harvester uses the time interval alone.
If an ID first appears in both recent and historical data, its earlier
records may wait for a full refresh.

The time bounds come from `time_coverage_start` and `time_coverage_end`,
falling back to the listing. Missing or invalid bounds disable time-based
reuse. Profile inventories can still be compared without dates. Summary
keys rotate every 30 days, staggered by dataset. A changed start, earlier
end, changed variable list or missing summary also leads to a fresh query.
Changes within an existing profile and historical edits under existing IDs
may wait until a full scan. Use `force=true` to reconcile them immediately.

### Request limits

Datasets are harvested **one at a time per server**. Responses are streamed
and abandoned past 200 MB (`RESPONSE_TOO_LARGE`). Transient statuses (408,
413, 502, 503, 520, 522, 524) are retried 3 times with backoff; each data
request may take up to 1 hour. HTTP 500 responses are inspected immediately
because ERDDAP uses them for query errors. A 404, "no matching results" or
"orderByCount not available" is treated as an empty result. A tabledap
"too much data" response triggers size handling.
A 504 is not retried immediately: ERDDAP keeps computing the query after the
gateway gives up, so the whole dataset is retried once at the end of the
server's pass, at least 20 minutes after the first 504, to pick up the cached
result.

## Point-like tabledap types: `TimeSeries`, `Profile`, `TimeSeriesProfile`

One row per **feature** (a station, a cast, or a station's profile series)
in `cde.profiles`, identified by the dataset's `cf_role` variables
(`timeseries_id`, `profile_id`).

| Step | How | Requests |
| --- | --- | --- |
| Feature list | `distinct()` over the `cf_role` variables. When they are all `subsetVariables`, ERDDAP answers from its subset table, and per-feature lat/lon come along if latitude and longitude are subset variables too. If the `distinct()` is empty (a never-filled `cf_role` column), `orderByMinMax` with `time` instead. No request when the only `cf_role` variable is a `byte`: the IOOS template's dataless `platform` container, so the dataset is one feature whose ranges come from metadata. A `timeseries_id` on `time` is refused (`NO_PROFILES_FOUND`) without a request, since its `distinct()` lists every record. | 0–2 |
| Time / depth range | Single-feature dataset: `actual_range`, else `time_coverage_start`/`end` (missing end = ongoing). Otherwise `orderByMinMax("<cf_role vars>,time")`, and the same for `depth`/`altitude`. | 0–2 |
| Position | Single-feature dataset: `actual_range` or `geospatial_*` globals. Subset-table positions when available. Otherwise `orderByMinMax` on latitude and on longitude. | 0–2 |
| Record count, days with data, EOVs | See *Counting* below. | 0–3 |

**Position.** Each feature keeps its lat/lon bounding box for spatial search.
Its map point is the exact position, or the box midpoint when the box
diagonal is at most 1 km. Larger boxes stay searchable, listed and
downloadable, but are kept off the map: they are neither drawn as dots nor
counted in the hex layer (reported as a warning on the harvest dashboard).
Antimeridian-crossing boxes are measured the short way.

**Counting** — the costliest scan, so the cheapest available answer wins:

1. *`time_coverage_resolution` set* (multi-day types only): records =
   timesteps over each feature's span × rows per timestep. No count request.
   For `TimeSeriesProfile`, rows per timestep is sampled with one request at
   the earliest timestep. Days with data fall back to the span; every feature
   gets the dataset's EOVs.
2. *Multi-day types* (`TimeSeries`, `TimeSeriesProfile`): one
   `orderByCount("<cf_role vars>,time/86400")` returns, per feature and UTC
   day, the record count and the non-null count of each EOV-mapped variable.
   This gives the exact set of days with data, the record count, and which
   EOVs each feature actually holds. Skipped when features × span-days
   exceeds 20 M rows; falls through to step 3 when the server refuses the
   interval grouping, the response is empty, oversized or unusable, or no
   feature matched. Features missing from a partial answer use their span.
3. *Otherwise* (`Profile`, or when 2 failed): a plain per-feature
   `orderByCount("<cf_role vars>")`, including the EOV-mapped variables to
   detect per-feature EOVs; on failure it is retried without them and every
   feature gets the dataset's EOVs. A single-feature dataset spanning 30+
   days counts its first 30 days and extrapolates.

A failed step 2 never drops the dataset: when the day set is unknown the
database derives `days` from the time span (an over-count), and the attempt
carries a `DAY_COUNT_FALLBACK` [warning](workflow.md#warnings). Step 3 is
required: if it fails, no feature has a record count and the dataset ends as
`NO_PROFILES_FOUND` (or `RESPONSE_TOO_LARGE` when the response passed the
cap).

Features are also dropped when their position, time bounds or depth are
unusable: no lat/lon box or time bounds, latitude outside ±90°, longitude
outside ±180°, depth below 15 000 m or above 100 m altitude. The attempt
records them as a `FEATURES_DROPPED` [warning](workflow.md#warnings) with a
sample of the feature ids.

**Type differences**

- `Profile` — one feature per cast; a cast is a single day, so its span is its
  day set and step 2 is never run.
- `TimeSeries` — one feature per station, spanning many days.
- `TimeSeriesProfile` — a `profile_id` that *is* `time` is dropped before the
  feature list (one "profile" per timestamp would scan the whole dataset).
  Each profile is its own feature, unless any station holds more than 2 000
  profiles: then every station is collapsed to one feature per
  `timeseries_id` with an `n_profiles` count, and its box covers all of its
  profiles' positions.

## Moving platforms: `Trajectory`, `TrajectoryProfile`

Gliders, drifters, ships underway. Position changes every record, so there is
no per-feature point. Two outputs, both reduced on the ERDDAP server so the
response scales with trajectory-days, not with the full-resolution track:

- **Per-day stats** (`cde.trajectory_days`): one row per (trajectory, UTC
  day) with the record count (`orderByCount("<trajectory_id>,time/86400")`)
  and depth range (`orderByMinMax(...,depth)`; skipped when `depth`'s
  `actual_range` is constant; best-effort, so a failed or empty depth
  query, e.g. an all-NaN `depth`, keeps the days at depth 0).
  `TrajectoryProfile` also counts distinct profiles per day with
  `orderByMin("<trajectory_id>,<profile_id>,time")`, whose result is reused
  for the track.
- **Track points** (`cde.trajectory_points`): ordered, downsampled fixes.
  - `Trajectory`: one `orderByMin("<trajectory_id>,time/<interval>,time")`,
    the interval sized from the active trajectory-day count so the response
    stays near 300 k candidate fixes (10 min to 1 day). On an HTTP error a
    sub-daily query is retried at a 1-day interval.
  - `TrajectoryProfile`: one fix per profile (its first sample), from the
    per-day profile query above.
  - `Trajectory` tracks are then simplified locally (Douglas-Peucker, 0.5 km
    tolerance), capped at 50 fixes per active day (1 000–60 000; an even
    stride applies if simplifying is not enough), and densified so no
    retained segment exceeds 25 km. `TrajectoryProfile` tracks are only
    simplified when they exceed the cap.
  - Invalid fixes (e.g. Argo 99.999 fill values) and duplicate
    (trajectory, time) rows are dropped.

The database sweeps the track segments through the hex grid to build the map
coverage and apportions the per-day stats across the hexes each day's track
crossed, by time spent in each. A segment is treated as a data gap, and
dropped from both the drawn line and the sweep, when it crosses more than
180° of longitude, when its time gap exceeds both 48 h and 4× the
trajectory's median fix interval, or when it is longer than 50 km with less
than 96 h between fixes. A dataset without a `cf_role=trajectory_id` is
treated as one trajectory. One whose `cf_role=trajectory_id` has more values than days
covered, most within a single day (a per-dive counter, as on the C-PROOF
gliders), is kept as published but flagged `TRAJECTORY_ID_PER_SEGMENT`.

**Fallback** for servers without `orderBy` interval grouping, or when the
server-side query returns nothing or stays too large after time windows: only the id/lat/lon/time(/depth) columns
are downloaded in monthly chunks (from the published coverage or listing; one
request when both are missing) and reduced locally, with the track taken as
the first fix per 30 minutes. A chunk that fails with an HTTP error is
skipped. When a chunk exceeds the server or Explore limit, the harvester
halves its length and keeps the smaller window for subsequent requests.
It stops if the remaining span would need more than 16 more windows.
A day grouping timeout (408, 504, 522 or 524) stops the attempt before any
raw download. An oversized single day
or an oversized response without coverage dates fails the per-day stats
(`RESPONSE_TOO_LARGE`). If track grouping also fails, the harvester reuses
the fixes reduced during day counting to avoid downloading the records twice.

The track is best-effort: a failed or oversized track extraction never fails
a dataset whose per-day stats succeeded, and the loader then keeps the
dataset's previously stored track.

## Descriptive metadata

Every harvested dataset (tabledap and griddap) also stores what its ACDD global
attributes say about it, with no extra request, in `cde.datasets.metadata`
(jsonb) for the dataset page:

| Field | ERDDAP global attributes |
| --- | --- |
| Abstract | `summary` (French: `summary_fr`, `summary_fra`) |
| Citation, acknowledgement | `citation`, `acknowledgement` |
| DOI | `doi` |
| License | `license` (a link when it is a URL, else the text) |
| Contacts | `creator_*` (cited author), `publisher_*`, `contributor_name` / `contributor_role` |
| Keywords | `keywords` (French: `keywords_fr`) |
| Dates | `date_created`, `date_issued`, `date_modified` |
| Time and depth extent | `time_coverage_start`/`end`, `geospatial_vertical_min`/`max` |
| Projects, history | `project`, `history` |
| Links | `infoUrl`, URLs in `references` |

These fill in only what the CKAN record leaves empty, field by field. CKAN
wins where it has a value. See
[Descriptive metadata](workflow.md#descriptive-metadata) for the merge.

## `Grid` (griddap)

Metadata only — no data request and no per-feature rows. From the `info`
page:

- **Where:** lat/lon from `actual_range` or `geospatial_*` globals.
  0–360° longitudes are wrapped to −180–180 (a span of 360° or more becomes
  −180–180); a min > max result marks an antimeridian crossing. Depth from
  `geospatial_vertical_*`, else the depth/altitude dimension.
- **When:** the `time` dimension's range, else `time_coverage_start`/`end`,
  else the listing's `minTime`/`maxTime`. Static grids without a time axis
  are accepted.
- **What:** each dimension (size, range, spacing, units) and each data
  variable (with its EOVs), stored on `cde.datasets` and used for the WMS
  overlay.

A grid with no usable lat/lon extent fails compliance as
`MISSING_REQUIRED_VARS`.

**Unusual layouts.**

- *Single-point grids* (size-1 latitude and longitude axes, e.g. a tide-gauge
  forecast) keep their zero-area extent. The database stores it as a point and
  the map draws it as a dot in the grid layer. It stays a `Grid` dataset:
  linked to griddap, not downloadable through CDE.
- *Curvilinear grids* (model grids indexed by `gridY`/`gridX`, with 2-D
  latitude/longitude published only in a separate dataset) have no lat/lon
  axis to read. CF would attach those 2-D coordinates through `coordinates`,
  but a griddap can't serve them next to data variables of another shape. So
  the extent comes from the ACDD `geospatial_lat/lon_min/max` globals, which
  the publisher must set. Without them the dataset is skipped as
  `MISSING_REQUIRED_VARS`, and the skip message names the globals. The same
  applies to a grid of 2-D latitude/longitude variables, which ERDDAP gives
  no `actual_range`.

## In the database

| Harvest output | Table | What the loader adds |
| --- | --- | --- |
| Dataset row (all types) | `cde.datasets` | CKAN title, organizations and link ([CKAN](workflow.md#ckan)); merged day ranges; [descriptive metadata](#descriptive-metadata) merged with CKAN's |
| Point-like features | `cde.profiles` | Map point in `cde.points`, hex membership for the map layer |
| Trajectory day stats and track | `cde.trajectory_days`, `cde.trajectory_points` | Track summary, then the hex sweep into `cde.trajectory_hexes` |
| Grid | `cde.datasets` only | — |

Each server run replaces the rows of the datasets it harvested (track points
only when new ones were shipped). It also prunes datasets of that server that
are no longer listed upstream (see [Loading](workflow.md#loading)).

## Reason codes

| Code | Status | Meaning |
| --- | --- | --- |
| `UNCHANGED` | skipped | Croissant hash unchanged; stored rows kept |
| `CDM_DATA_TYPE_UNSUPPORTED` | skipped | `cdm_data_type` is not one of the supported types |
| `ON_SKIP_LIST` | skipped | Listed in `skipped_datasets.json` |
| `INGEST_FLAG_FALSE` | skipped | `cde_ingest=false` global attribute |
| `MISSING_REQUIRED_VARS` | skipped | No `time` / `latitude` / `longitude` (or no readable `info` page); a grid without a lat/lon extent |
| `NO_SUPPORTED_VARIABLES` | skipped | No `standard_name` maps to an EOV |
| `DEPTH_AND_ALTITUDE` | skipped | Both `depth` and `altitude` present |
| `NO_PROFILES_FOUND` | skipped | Feature extraction returned nothing (no `cf_role` variable or a failed record count); the message names which |
| `EMPTY_VARIABLE` | error | A declared variable (`cf_role` ids, time/depth, lat/lon) has no values: its per-feature query returned no rows |
| `HTTP_ERROR` | error | ERDDAP answered an error status after retries (other than those read as an empty result); the message holds ERDDAP's own error text |
| `RESPONSE_TOO_LARGE` | error | A required query exceeded the ERDDAP limit or Explore’s 200 MB cap |
| `UNKNOWN_ERROR` | error | Any other exception |
| `LOAD_FAILED` | error | Harvested, but the run's database load failed; stored rows kept from the last run |

On an incremental load, a dataset that errors or is skipped keeps the rows
loaded by an earlier run. That includes compliance skips such as
`INGEST_FLAG_FALSE`. The one exception is `NO_PROFILES_FOUND`: the dataset is
removed, because the server was reached and it has nothing to show.
