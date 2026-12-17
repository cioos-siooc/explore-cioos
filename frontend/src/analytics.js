const withSlash = (url) => (url.endsWith("/") ? url : `${url}/`);

function loadScript(src, attrs = {}) {
  const script = document.createElement("script");
  script.async = true;
  Object.assign(script.dataset, attrs);
  script.src = src;
  document.head.appendChild(script);
}

export function initPlausible(url, domain) {
  if (!url || !domain) return;
  loadScript(`${withSlash(url)}js/script.hash.outbound-links.js`, { domain });
}

export function initMatomo(url, siteId) {
  if (!url || !siteId) return;
  const base = withSlash(url);
  const paq = (window._paq = window._paq || []);
  // Cookieless: the privacy notice promises no cookies, so no consent banner.
  paq.push(["disableCookies"]);
  paq.push(["trackPageView"]);
  paq.push(["enableLinkTracking"]);
  paq.push(["setTrackerUrl", `${base}matomo.php`]);
  paq.push(["setSiteId", siteId]);
  loadScript(`${base}matomo.js`);
}

initPlausible(process.env.PLAUSIBLE_URL, process.env.PLAUSIBLE_DOMAIN);
initMatomo(process.env.MATOMO_URL, process.env.MATOMO_SITE_ID);
