const test = require("node:test");
const assert = require("node:assert/strict");
const singleFlight = require("./singleFlight");

test("shares only overlapping work for identical keys", async () => {
  const run = singleFlight();
  let calls = 0;
  const load = () => ++calls;
  assert.deepEqual(
    await Promise.all([run("a", load), run("a", load), run("b", load)]),
    [1, 1, 2],
  );
  assert.equal(await run("a", load), 3);
});

test("all waiters see a failure and the next request retries", async () => {
  const run = singleFlight();
  const first = run("a", () => {
    throw new Error("offline");
  });
  const second = run("a", () => "unexpected");
  await Promise.all([
    assert.rejects(first, /offline/),
    assert.rejects(second, /offline/),
  ]);
  assert.equal(await run("a", () => "ok"), "ok");
});
