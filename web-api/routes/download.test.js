const test = require("node:test");
const { mock } = require("node:test");
const assert = require("node:assert/strict");

const shapeQueryStub = require("../test/shapeQueryStub");

const shapeQuery = shapeQueryStub.install();

const { createTestApp } = require("../test/testApp");
const { agent, db, resetCache } = createTestApp();

// Cloudflare's siteverify answer for the request's Turnstile token.
let siteverify;

test.beforeEach(() => {
  db.reset();
  shapeQuery.reset();
  resetCache();
  siteverify = { success: true };
  mock.method(globalThis, "fetch", async () => ({
    json: async () => siteverify,
  }));
});

test.afterEach(() => mock.restoreAll());

const BODY = { email: "diver@example.com", turnstileToken: "turnstile-token" };

const VALID_QUERY = {
  latMin: "40",
  latMax: "50",
  lonMin: "-70",
  lonMax: "-50",
};

test("queues a download job and returns the matched count", async () => {
  shapeQuery.queueResult([{ pk_url: 1, size: 1000 }]);
  db.queueRaw([
    { json_agg: [{ dataset_id: "obs_270" }, { dataset_id: "obs_512" }] },
  ]);
  db.queueRows({}); // the .insert() into cde.download_jobs

  const res = await agent.post("/download").query(VALID_QUERY).send(BODY);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { count: 2 });
  assert.match(db.queries[1], /insert into "cde"\."download_jobs"/i);
});

test("nothing matched: returns count 0 and never inserts a job", async () => {
  shapeQuery.queueResult([]);
  db.queueRaw([{ json_agg: null }]);

  const res = await agent.post("/download").query(VALID_QUERY).send(BODY);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { count: 0 });
  assert.equal(db.queries.length, 1); // only the SELECT, no insert
});

test("a taxon selection with OBIS disabled queues nothing at all, without a branch query", async () => {
  // createDBFilter still makes its own db.raw call to resolve the taxon to
  // aphia ids; only the route's own query never runs.
  shapeQuery.queueResult([]);
  db.queueRaw([{ aphia_id: 126436 }]);
  const res = await agent
    .post("/download")
    .query({
      ...VALID_QUERY,
      scientificNames: "Gadus morhua",
      includeObis: "false",
    })
    .send(BODY);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { count: 0 });
  assert.equal(db.queries.length, 1); // only the aphia lookup, no branch query
});

test("verifies the Turnstile token with Cloudflare before queueing", async () => {
  shapeQuery.queueResult([{ pk_url: 1, size: 1000 }]);
  db.queueRaw([{ json_agg: [{ dataset_id: "obs_270" }] }]);
  db.queueRows({});

  const res = await agent.post("/download").query(VALID_QUERY).send(BODY);

  assert.equal(res.status, 200);
  const [url, init] = globalThis.fetch.mock.calls[0].arguments;
  assert.match(url, /challenges\.cloudflare\.com\/turnstile\/v0\/siteverify/);
  assert.equal(init.body.get("response"), BODY.turnstileToken);
});

test("requires a Turnstile token, before any query", async () => {
  const res = await agent
    .post("/download")
    .query(VALID_QUERY)
    .send({ email: BODY.email });

  assert.equal(res.status, 400);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  assert.equal(db.queries.length, 0);
});

test("rejects a token Cloudflare refuses, before any query or job", async () => {
  siteverify = { success: false, "error-codes": ["timeout-or-duplicate"] };

  const res = await agent.post("/download").query(VALID_QUERY).send(BODY);

  assert.equal(res.status, 403);
  assert.equal(db.queries.length, 0);
});

test("answers 503 when Cloudflare cannot be reached", async () => {
  globalThis.fetch.mock.mockImplementation(async () => {
    throw new Error("connect ETIMEDOUT");
  });
  const error = console.error;
  console.error = () => {};
  try {
    const res = await agent.post("/download").query(VALID_QUERY).send(BODY);
    assert.equal(res.status, 503);
  } finally {
    console.error = error;
  }
  assert.equal(db.queries.length, 0);
});

test("requires a valid email", async () => {
  const res = await agent
    .post("/download")
    .query(VALID_QUERY)
    .send({ ...BODY, email: "not-an-email" });
  assert.equal(res.status, 400);
});

test("ignores an email in the query string — it belongs in the body", async () => {
  const res = await agent
    .post("/download")
    .query({ ...VALID_QUERY, email: BODY.email });
  assert.equal(res.status, 400);
});

test("keeps the email out of the log line", async () => {
  shapeQuery.queueResult([{ pk_url: 1, size: 1000 }]);
  db.queueRaw([{ json_agg: [{ dataset_id: "obs_270" }] }]);
  db.queueRows({});
  const logged = [];
  const log = console.log;
  console.log = (...args) => logged.push(args.join(" "));
  try {
    await agent.post("/download").query(VALID_QUERY).send(BODY);
  } finally {
    console.log = log;
  }
  assert.ok(logged.length > 0);
  assert.ok(logged.every((line) => !line.includes(BODY.email)));
});

// shapeValidators() treats no shape at all as a valid, unbounded selection;
// it only rejects a half-specified bbox (see the next test).
test("with no shape at all, still accepted — queues against an unbounded selection", async () => {
  shapeQuery.queueResult([]);
  db.queueRaw([{ json_agg: null }]);
  const res = await agent.post("/download").send(BODY);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { count: 0 });
});

test("rejects a half-specified bounding box", async () => {
  const res = await agent
    .post("/download")
    .query({ latMin: "40", latMax: "50" })
    .send(BODY);
  assert.equal(res.status, 400);
});

test("is never cached — two identical requests both queue a job", async () => {
  shapeQuery.queueResult([{ pk_url: 1, size: 1000 }]);
  db.queueRaw([{ json_agg: [{ dataset_id: "obs_270" }] }]);
  db.queueRows({});
  const first = await agent.post("/download").query(VALID_QUERY).send(BODY);
  assert.equal(first.status, 200);

  shapeQuery.queueResult([{ pk_url: 1, size: 1000 }]);
  db.queueRaw([{ json_agg: [{ dataset_id: "obs_270" }] }]);
  db.queueRows({});
  const second = await agent.post("/download").query(VALID_QUERY).send(BODY);
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, { count: 1 });
});

test("rejects an unknown output format", async () => {
  const res = await agent
    .post("/download")
    .query({ ...VALID_QUERY, format: "xlsx" })
    .send(BODY);
  assert.equal(res.status, 400);
});

test("rejects an OBIS format OBIS has no rendition of", async () => {
  const res = await agent
    .post("/download")
    .query({ ...VALID_QUERY, obisFormat: "nccf" })
    .send(BODY);
  assert.equal(res.status, 400);
});

test("queues the OBIS format beside the ERDDAP one, not as a filter", async () => {
  shapeQuery.queueResult([{ pk_url: 1, size: 1000 }]);
  db.queueRaw([{ json_agg: [{ dataset_id: "obs_270" }] }]);
  db.queueRows({});

  await agent
    .post("/download")
    .query({ ...VALID_QUERY, format: "nccf", obisFormat: "parquet" })
    .send(BODY);

  const insert = db.queries[1];
  assert.match(insert, /"format":"nccf","obis_format":"parquet"/);
  assert.doesNotMatch(insert, /"filters":\{[^}]*obisFormat/);
  assert.doesNotMatch(insert, /"explorer_url":"[^"]*obisFormat/);
});

test("queues the chosen format and the filters as sent, without the email", async () => {
  shapeQuery.queueResult([{ pk_url: 1, size: 1000 }]);
  db.queueRaw([{ json_agg: [{ dataset_id: "obs_270" }] }]);
  db.queueRows({});

  await agent
    .post("/download")
    .query({ ...VALID_QUERY, format: "nccf", eovs: "seaSurfaceTemperature" })
    .send(BODY);

  const insert = db.queries[1];
  assert.match(insert, /"format":"nccf"/);
  assert.match(insert, /"filters":\{[^}]*"eovs":"seaSurfaceTemperature"/);
  assert.doesNotMatch(insert, /"filters":\{[^}]*diver@example\.com/);
});

test("gives each job a full random UUID, which names its archive", async () => {
  shapeQuery.queueResult([{ pk_url: 1, size: 1000 }]);
  db.queueRaw([{ json_agg: [{ dataset_id: "obs_270" }] }]);
  db.queueRows({});

  await agent.post("/download").query(VALID_QUERY).send(BODY);

  assert.match(
    db.queries[1],
    /"job_id":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/,
  );
});

test("links the package back to the selection in the Data Explorer", async () => {
  shapeQuery.queueResult([{ pk_url: 1, size: 1000 }]);
  db.queueRaw([{ json_agg: [{ dataset_id: "obs_270" }] }]);
  db.queueRows({});
  const polygon = "[[-65,44],[-62,44],[-63,45],[-65,44]]";

  await agent
    .post("/download")
    .query({
      eovs: "seaSurfaceTemperature",
      polygon,
      lang: "fr",
      format: "nccf",
    })
    .send(BODY);

  const url = new URL(db.queries[1].match(/"explorer_url":"([^"]+)"/)[1]);
  assert.equal(url.origin + url.pathname, "http://localhost:8098/");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    eovs: "seaSurfaceTemperature",
    polygon,
    lang: "fr",
  });
});

test("defaults to CSV and passes each dataset's matched feature IDs and metadata", async () => {
  shapeQuery.queueResult([{ pk_url: 1, size: 1000 }]);
  db.queueRaw([{ json_agg: [{ dataset_id: "obs_270" }] }]);
  db.queueRows({});

  await agent.post("/download").query(VALID_QUERY).send(BODY);

  assert.match(db.queries[0], /AS feature_ids/);
  assert.match(db.queries[0], /d\.metadata/);
  assert.match(db.queries[0], /d\.table_variables/);
  assert.match(db.queries[1], /"format":"csv"/);
});
