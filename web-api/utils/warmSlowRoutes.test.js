const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");

const { warmSlowRoutes } = require("./warmSlowRoutes");

test("warms routes one at a time and carries on past a failure", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  const events = [];
  let inFlight = 0;
  const server = http.createServer((req, res) => {
    inFlight += 1;
    events.push({ url: req.url, inFlight });
    setTimeout(() => {
      inFlight -= 1;
      res.statusCode = req.url === "/fails" ? 500 : 200;
      res.end("{}");
    }, 20);
  });
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    await warmSlowRoutes(`http://127.0.0.1:${server.address().port}`, [
      "/fails",
      "/a?x=1",
      "/b",
    ]);
  } finally {
    server.close();
  }

  assert.deepStrictEqual(events, [
    { url: "/fails", inFlight: 1 },
    { url: "/a?x=1", inFlight: 1 },
    { url: "/b", inFlight: 1 },
  ]);
  assert.strictEqual(console.warn.mock.callCount(), 1);
});

test("an unreachable server is logged, not thrown", async (t) => {
  t.mock.method(console, "warn", () => {});
  await warmSlowRoutes("http://127.0.0.1:1", ["/legend"]);
  assert.strictEqual(console.warn.mock.callCount(), 1);
});
