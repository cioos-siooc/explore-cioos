const test = require("node:test");
const assert = require("node:assert/strict");

const { createTestApp } = require("../test/testApp");
const createDBFilter = require("../utils/dbFilter");

const { agent, db, resetCache } = createTestApp();

test.beforeEach(() => {
  db.reset();
  resetCache();
});

const FAKE_TILE = Buffer.from("fake-mvt-bytes");

test("GET /tiles/:z/:x/:y.mvt returns a binary MVT tile", async () => {
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);

  const res = await agent.get("/tiles/6/20/20.mvt");

  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "application/x-protobuf");
  assert.equal(res.text, FAKE_TILE.toString());
});

test("GET /tiles/:z/:x/:y.mvt works at point zoom (z>=7) too", async () => {
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);
  const res = await agent.get("/tiles/10/512/512.mvt");
  assert.equal(res.status, 200);
  assert.match(db.queries[0], /d\.platform as platform/);
});

test("GET /tiles/:z/:x/:y.mvt rejects an unknown metric", async () => {
  const res = await agent.get("/tiles/6/20/20.mvt").query({ metric: "bogus" });
  assert.equal(res.status, 400);
  assert.equal(db.queries.length, 0);
});

test("GET /tiles/:z/:x/:y.mvt rejects tile coordinates outside the grid at that zoom", async () => {
  // 2**6 = 64 columns/rows at zoom 6; 999 is out of range.
  const res = await agent.get("/tiles/6/999/20.mvt");
  assert.equal(res.status, 400);
  assert.equal(db.queries.length, 0);
});

test("GET /tiles/:z/:x/:y.mvt rejects a negative zoom", async () => {
  const res = await agent.get("/tiles/-1/0/0.mvt");
  assert.equal(res.status, 400);
});

test("GET /tiles/:z/:x/:y.mvt an OBIS-only selection drops the profiles/trajectory branches", async () => {
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);
  const res = await agent.get("/tiles/6/20/20.mvt").query({ obisNodes: "n1" });
  assert.equal(res.status, 200);
  const sql = db.queries[0];
  assert.doesNotMatch(sql, /FROM cde\.profiles/);
  assert.doesNotMatch(sql, /FROM cde\.trajectory_hexes/);
});

test("GET /tiles/:z/:x/:y.mvt widens the cell prefilter toward the poles", async () => {
  // Equal-area hexes are larger in EPSG:3857 the further they are from the
  // equator, so a straddling hex reaches further past a polar tile's edge.
  const expandFor = async (y) => {
    db.reset();
    resetCache();
    db.queueRaw([{ st_asmvt: FAKE_TILE }]);
    await agent.get(`/tiles/12/2000/${y}.mvt`);
    return Number(
      db.queries[0].match(/ST_Expand\(ST_TileEnvelope\([^)]*\), (\d+)\)/)[1],
    );
  };
  // z12: past the zoom where the tile-width floor outweighs a cell.
  const equator = await expandFor(2048);
  const arctic = await expandFor(680); // ~76N
  assert.ok(arctic > 3 * equator, `${arctic} vs ${equator}`);
});

const ROLLUP = /FROM cde\.hexes_zoom_0_rollup/;

test("GET /tiles/:z/:x/:y.mvt reads the coarse rollup for a dataset-level selection", async () => {
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);
  await agent.get("/tiles/2/1/1.mvt").query({
    metric: "days",
    erddapServers: "https://e",
    includeObis: "false",
  });
  const sql = db.queries[0];
  assert.match(sql, ROLLUP);
  assert.doesNotMatch(sql, /FROM cde\.(profiles|trajectory_hexes|obis_cells)/);
  assert.match(sql, /source = 'profiles'/);
  assert.match(sql, /source = 'trajectory'/);
  assert.doesNotMatch(sql, /source = 'obis'/);
  assert.match(sql, /unnest\(day_ranges\) metric_days\(day\)/);
});

test("GET /tiles/:z/:x/:y.mvt carries the type toggles into the rollup", async () => {
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);
  await agent
    .get("/tiles/2/1/1.mvt")
    .query({ profileTypes: "Profile", includeTrajectory: "false" });
  const sql = db.queries[0];
  assert.match(
    sql,
    /source = 'profiles' AND dataset_pk IN \(SELECT pk FROM cde\.datasets WHERE cdm_data_type IN \('Profile'\)\)/,
  );
  assert.doesNotMatch(sql, /source = 'trajectory'/);
});

test("GET /tiles/:z/:x/:y.mvt falls back to the feature tables off the coarse tier or for a feature-level filter", async () => {
  for (const [path, query] of [
    ["/tiles/2/1/1.mvt", { timeMin: "2020-01-01T00:00:00Z" }],
    ["/tiles/2/1/1.mvt", { depthMax: "100" }],
    ["/tiles/5/10/10.mvt", {}],
  ]) {
    db.reset();
    db.queueRaw([{ st_asmvt: FAKE_TILE }]);
    await agent.get(path).query(query);
    assert.doesNotMatch(db.queries[0], ROLLUP, path);
    assert.match(db.queries[0], /FROM cde\.profiles/, path);
  }
});

test("GET /tiles/cells/:z/:x/:y.mvt returns a binary MVT tile", async () => {
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);

  const res = await agent.get("/tiles/cells/6/20/20.mvt");

  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "application/x-protobuf");
  assert.equal(res.text, FAKE_TILE.toString());
  assert.match(db.queries[0], /trajectory_count/);
  assert.match(db.queries[0], /obis_count/);
});

test("GET /tiles/cells/:z/:x/:y.mvt still aggregates as hexes past the point-tier zoom", async () => {
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);
  const res = await agent.get("/tiles/cells/10/512/512.mvt");
  assert.equal(res.status, 200);
  assert.match(db.queries[0], /coverage-hexes-layer/);
});

test("GET /tiles/cells/:z/:x/:y.mvt rejects out-of-grid tile coordinates", async () => {
  const res = await agent.get("/tiles/cells/6/999/20.mvt");
  assert.equal(res.status, 400);
});

test("GET /tiles/tracks/:z/:x/:y.mvt requires timeMin and timeMax", async () => {
  const res = await agent.get("/tiles/tracks/6/20/20.mvt");
  assert.equal(res.status, 400);
  assert.equal(db.queries.length, 0);
});

test("GET /tiles/tracks/:z/:x/:y.mvt requires timeMax even when timeMin is given", async () => {
  const res = await agent
    .get("/tiles/tracks/6/20/20.mvt")
    .query({ timeMin: "2020-01-01T00:00:00Z" });
  assert.equal(res.status, 400);
});

test("GET /tiles/tracks/:z/:x/:y.mvt 204s when includeTrajectory=false, without querying", async () => {
  const res = await agent.get("/tiles/tracks/6/20/20.mvt").query({
    timeMin: "2020-01-01T00:00:00Z",
    timeMax: "2020-02-01T00:00:00Z",
    includeTrajectory: "false",
  });
  assert.equal(res.status, 204);
  assert.equal(db.queries.length, 0);
});

test("GET /tiles/tracks/:z/:x/:y.mvt 204s for an OBIS-only selection, without querying", async () => {
  const res = await agent.get("/tiles/tracks/6/20/20.mvt").query({
    timeMin: "2020-01-01T00:00:00Z",
    timeMax: "2020-02-01T00:00:00Z",
    obisNodes: "n1",
  });
  assert.equal(res.status, 204);
  assert.equal(db.queries.length, 0);
});

test("GET /tiles/tracks/:z/:x/:y.mvt returns a binary MVT tile with both track layers", async () => {
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);

  const res = await agent.get("/tiles/tracks/6/20/20.mvt").query({
    timeMin: "2020-01-01T00:00:00Z",
    timeMax: "2020-02-01T00:00:00Z",
  });

  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "application/x-protobuf");
  assert.equal(res.text, FAKE_TILE.toString());
  assert.match(db.queries[0], /track-lines/);
  assert.match(db.queries[0], /track-heads/);
});

test("GET /tiles/tracks/:z/:x/:y.mvt carries every dataset column the shared filter reads", async () => {
  const datasetLevel = {
    platforms: "p",
    organizations: "1",
    realtimeOnly: "true",
    obisNodes: "n1",
    erddapServers: "https://e",
    obisCatalogues: "SLGO",
    excludeObisCatalogues: "DataStream",
    datasetPKs: "1",
  };
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);
  const res = await agent.get("/tiles/tracks/6/20/20.mvt").query({
    timeMin: "2020-01-01T00:00:00Z",
    timeMax: "2020-02-01T00:00:00Z",
    ...datasetLevel,
  });
  assert.equal(res.status, 200);

  const sql = db.queries[0];
  const candRows = sql.slice(
    sql.indexOf("cand_rows AS"),
    sql.indexOf("FROM cde.trajectory_track_stats"),
  );
  const filter = (await createDBFilter(datasetLevel)).shared.toString();
  const read = new Set([...filter.matchAll(/\bd\.(\w+)/g)].map((m) => m[1]));
  assert.ok(read.has("ckan_sources"));
  for (const column of read) {
    assert.match(
      candRows,
      new RegExp(`\\bd\\.${column}\\b`),
      `cand_rows lacks d.${column}`,
    );
  }
});

test("GET /tiles/tracks/:z/:x/:y.mvt keeps every head, flagging the ones seen in the window's last week", async () => {
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);
  await agent.get("/tiles/tracks/6/20/20.mvt").query({
    timeMin: "2020-01-01T00:00:00Z",
    timeMax: "2020-02-01T00:00:00Z",
  });
  const sql = db.queries[0];
  const headMvt = sql.slice(
    sql.indexOf("head_mvt AS"),
    sql.indexOf("SELECT coalesce"),
  );
  const [selectList, where] = headMvt.split(/\bWHERE\b/);
  assert.match(selectList, /h\.time >= \S+ - interval '7 days' AS active/);
  assert.doesNotMatch(where, /h\.time/);
});

test("GET /tiles/tracks/:z/:x/:y.mvt rejects an unrecognized trajectoryTypes entry", async () => {
  const res = await agent.get("/tiles/tracks/6/20/20.mvt").query({
    timeMin: "2020-01-01T00:00:00Z",
    timeMax: "2020-02-01T00:00:00Z",
    trajectoryTypes: "NotAType",
  });
  assert.equal(res.status, 400);
});

test("GET /tiles/tracks/:z/:x/:y.mvt caps the candidate set at TRACKS_MAX_PER_TILE", async () => {
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);
  await agent.get("/tiles/tracks/6/20/20.mvt").query({
    timeMin: "2020-01-01T00:00:00Z",
    timeMax: "2020-02-01T00:00:00Z",
  });
  assert.match(db.queries[0], /LIMIT 2500/);
});

test("GET /tiles/tracks/:z/:x/:y.mvt carries every dataset column the shared filter reads into cand_rows", async () => {
  // The shared filter runs against cand_rows under the alias d, so every
  // d.<col> it emits must be selected there or Postgres 500s. Enable every
  // filter that emits one, so a new filter column fails here, not in prod.
  db.queueRaw([{ st_asmvt: FAKE_TILE }]);
  await agent.get("/tiles/tracks/6/20/20.mvt").query({
    timeMin: "2020-01-01T00:00:00Z",
    timeMax: "2020-02-01T00:00:00Z",
    realtimeOnly: "true",
    search: "temperature",
    datasetPKs: "1",
    excludeDatasetPKs: "2",
    obisNodes: "n",
    erddapServers: "https://e",
    obisCatalogues: "c",
    excludeErddapServers: "https://x",
    excludeObisNodes: "m",
    excludeObisCatalogues: "d",
  });
  const sql = db.queries[0];
  const candRows = sql.slice(
    sql.indexOf("cand_rows AS"),
    sql.indexOf("cand AS"),
  );
  const filter = sql.slice(sql.indexOf("cand AS"), sql.indexOf("pts AS"));
  const used = new Set([...filter.matchAll(/\bd\.(\w+)/g)].map((m) => m[1]));
  for (const col of ["search_tsv", "coverage_time_max", "ckan_sources"]) {
    assert.ok(used.has(col), `filter no longer emits d.${col}`);
  }
  for (const col of used) {
    assert.match(
      candRows,
      new RegExp(`d\\.${col}\\b`),
      `cand_rows lacks d.${col}`,
    );
  }
});

// /tiles/datasets must aggregate the same rows the tile did, one grouping
// level finer.

test("POST /tiles/datasets groups the tile's own rows by dataset", async () => {
  db.queueRaw([{ pk: 111, count: 1115 }]);
  const res = await agent
    .post("/tiles/datasets")
    .query({ z: 6, metric: "days" })
    .send({ hexes: [970] });

  assert.equal(res.status, 200);
  assert.deepEqual(res.body, [{ pk: 111, count: 1115 }]);
  const sql = db.queries[0];
  assert.match(sql, /GROUP BY d\.pk_url/);
  // The bucket restriction is pushed into each branch (the scan prune), and
  // each table names its bucket differently.
  assert.match(sql, /hex_pk = ANY\(/);
  assert.match(sql, /"hex_1_pk" = ANY\(/);
  // The total is the tile's to report, not this route's: re-deriving it by
  // summing these parts would be wrong for `days`, where they overlap.
  assert.doesNotMatch(sql, /GROUPING SETS/);
});

test("POST /tiles/datasets at point zoom buckets on the point, not a hex", async () => {
  db.queueRaw([]);
  await agent
    .post("/tiles/datasets")
    .query({ z: 10, metric: "days" })
    .send({ points: [42] });

  const sql = db.queries[0];
  assert.match(sql, /point_pk = ANY\(/);
  // Past z7 the cell tables are drawn by /tiles/cells instead, so the main
  // source is profiles alone — exactly as the tile route does it.
  assert.doesNotMatch(sql, /FROM cde\.trajectory_hexes/);
  assert.doesNotMatch(sql, /FROM cde\.obis_cells/);
});

test("POST /tiles/datasets takes a dense coverage cell's every marker", async () => {
  db.queueRaw([]);
  // Past what the old query-string form allowed (2000 chars).
  const points = Array.from({ length: 3000 }, (_, i) => 10000 + i);
  const res = await agent
    .post("/tiles/datasets")
    .query({ z: 9, metric: "days" })
    .send({ points });

  assert.equal(res.status, 200);
  assert.equal(db.queries.length, 1);
});

test("POST /tiles/datasets source=cells asks the coverage layer's sources", async () => {
  db.queueRaw([]);
  await agent
    .post("/tiles/datasets")
    .query({ z: 10, metric: "days", source: "cells" })
    .send({ hexes: [970] });

  const sql = db.queries[0];
  // /tiles/cells never reads profiles, and stays on hexes at any zoom.
  assert.doesNotMatch(sql, /FROM cde\.profiles/);
  assert.match(sql, /FROM cde\.trajectory_hexes/);
});

test("POST /tiles/datasets honours the layer switches the tile was drawn with", async () => {
  db.queueRaw([]);
  await agent
    .post("/tiles/datasets")
    .query({ z: 6, metric: "days", includeTrajectory: "false" })
    .send({ hexes: [970] });

  assert.doesNotMatch(db.queries[0], /FROM cde\.trajectory_hexes/);
});

test("POST /tiles/datasets requires buckets and rejects junk in the pk lists", async () => {
  const noBuckets = await agent.post("/tiles/datasets").query({ z: 6 });
  assert.equal(noBuckets.status, 400);

  const junk = await agent
    .post("/tiles/datasets")
    .query({ z: 6 })
    .send({ hexes: ["970; DROP TABLE cde.datasets"] });
  assert.equal(junk.status, 400);

  const notAList = await agent
    .post("/tiles/datasets")
    .query({ z: 6 })
    .send({ hexes: "970" });
  assert.equal(notAList.status, 400);

  const tooMany = await agent
    .post("/tiles/datasets")
    .query({ z: 6 })
    .send({ hexes: Array.from({ length: 10001 }, (_, i) => i) });
  assert.equal(tooMany.status, 400);

  const noZoom = await agent.post("/tiles/datasets").send({ hexes: [970] });
  assert.equal(noZoom.status, 400);

  assert.equal(db.queries.length, 0);
});
