// Shares one pending computation between concurrent callers with the same key.
//
// The unfiltered /legend runs for tens of seconds on a cold cache, and apicache
// only stores the response once it is done, so every request that arrives in
// the meantime (including the harvester's post-flush warm-up) would start its
// own copy of the same heavy query and slow all of them down. The entry is
// dropped as soon as the computation settles, so a failure is not remembered
// and the next request retries; the rejection still reaches every waiting
// caller (and Express's error handler / Sentry).
function coalesceInFlight() {
  const pending = new Map();

  function run(key, compute) {
    const existing = pending.get(key);
    if (existing) return existing;
    const promise = Promise.resolve()
      .then(compute)
      .finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  }

  run.size = () => pending.size;
  return run;
}

module.exports = { coalesceInFlight };
