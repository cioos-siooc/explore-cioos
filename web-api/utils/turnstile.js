const createError = require("http-errors");

const SITEVERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TIMEOUT_MS = 5000;

// Tokens are single-use, so a replayed or scripted request fails here.
async function verifyTurnstile(token) {
  let outcome;
  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: "POST",
      body: new URLSearchParams({
        secret: process.env.TURNSTILE_SECRET_KEY || "",
        response: token,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    outcome = await response.json();
  } catch (error) {
    throw createError(503, "Verification service unavailable", {
      cause: error,
    });
  }
  return outcome.success === true;
}

module.exports = { verifyTurnstile };
