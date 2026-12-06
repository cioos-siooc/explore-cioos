const test = require("node:test");
const { mock } = require("node:test");
const assert = require("node:assert/strict");

const { verifyTurnstile } = require("./turnstile");

test.afterEach(() => mock.restoreAll());

function answer(outcome) {
  return mock.method(globalThis, "fetch", async () => ({
    json: async () => outcome,
  }));
}

test("sends the secret and the token, and trusts only success: true", async () => {
  process.env.TURNSTILE_SECRET_KEY = "secret-key";
  const fetch = answer({ success: true });

  assert.equal(await verifyTurnstile("token"), true);
  const { body, signal } = fetch.mock.calls[0].arguments[1];
  assert.equal(body.get("secret"), "secret-key");
  assert.equal(body.get("response"), "token");
  assert.ok(signal instanceof AbortSignal);
});

test("a refused token is false, not an error", async () => {
  answer({ success: false, "error-codes": ["invalid-input-response"] });
  assert.equal(await verifyTurnstile("token"), false);
});

test("an unreachable or garbled siteverify is a 503", async () => {
  mock.method(globalThis, "fetch", async () => ({
    json: async () => {
      throw new SyntaxError("Unexpected token <");
    },
  }));
  await assert.rejects(verifyTurnstile("token"), { status: 503 });
});
