const test = require("node:test");
const assert = require("node:assert/strict");

const { coalesceInFlight } = require("./coalesceInFlight");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("concurrent callers with the same key share one computation", async () => {
  const run = coalesceInFlight();
  const gate = deferred();
  let calls = 0;
  const compute = () => {
    calls += 1;
    return gate.promise;
  };

  const first = run("/legend?metric=days", compute);
  const second = run("/legend?metric=days", compute);
  gate.resolve("result");

  assert.deepEqual(await Promise.all([first, second]), ["result", "result"]);
  assert.equal(calls, 1);
});

test("different keys compute separately", async () => {
  const run = coalesceInFlight();
  let calls = 0;
  const compute = async () => (calls += 1);

  await Promise.all([run("a", compute), run("b", compute)]);

  assert.equal(calls, 2);
});

test("the entry is dropped once settled, so the next call recomputes", async () => {
  const run = coalesceInFlight();
  let calls = 0;
  const compute = async () => (calls += 1);

  await run("k", compute);
  assert.equal(run.size(), 0);
  await run("k", compute);

  assert.equal(calls, 2);
});

test("a failure reaches every waiter and is not remembered", async () => {
  const run = coalesceInFlight();
  const gate = deferred();
  const failing = () => gate.promise;

  const first = run("k", failing);
  const second = run("k", failing);
  gate.reject(new Error("statement timeout"));

  await assert.rejects(first, /statement timeout/);
  await assert.rejects(second, /statement timeout/);
  assert.equal(run.size(), 0);
  assert.equal(await run("k", async () => "ok"), "ok");
});
