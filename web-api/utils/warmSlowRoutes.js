// SLOW_DEFAULT_ROUTES in harvester/cde_harvester/redisFunctions.py, without
// nginx's /api prefix. A deploy starts redis empty and the harvester only warms
// after a load, so otherwise the first visitor computes these cold.
const SLOW_ROUTES = [
  "/legend?metric=days",
  "/coverageHistogram?groupBy=source&count=days&view=timeline&",
];

// One at a time: concurrently they compete for the database.
async function warmSlowRoutes(baseUrl, routes = SLOW_ROUTES) {
  for (const route of routes) {
    const started = Date.now();
    try {
      const res = await fetch(baseUrl + route);
      await res.arrayBuffer();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      console.log(
        `Warmed ${route} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
      );
    } catch (err) {
      console.warn(`Cache warm-up failed for ${route}: ${err.message}`);
    }
  }
}

module.exports = { warmSlowRoutes, SLOW_ROUTES };
