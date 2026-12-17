import { afterEach, describe, expect, it } from "vitest";

import { initMatomo, initPlausible } from "./analytics.js";

const scripts = () => [...document.head.querySelectorAll("script")];

afterEach(() => {
  delete window._paq;
  scripts().forEach((s) => s.remove());
});

describe("analytics", () => {
  it("loads nothing in the test build, which sets no tracker", () => {
    expect(window._paq).toBeUndefined();
    expect(scripts()).toHaveLength(0);
  });

  it("needs both values to turn a tracker on", () => {
    initPlausible("https://plausible.example.org/", "");
    initPlausible("", "explore.example.org");
    initMatomo("https://matomo.example.org/", "");
    initMatomo("", "2");
    expect(window._paq).toBeUndefined();
    expect(scripts()).toHaveLength(0);
  });

  it("loads Plausible for the configured domains", () => {
    initPlausible(
      "https://plausible.example.org",
      "a.example.org,b.example.org",
    );
    const [script] = scripts();
    expect(script.src).toBe(
      "https://plausible.example.org/js/script.hash.outbound-links.js",
    );
    expect(script.dataset.domain).toBe("a.example.org,b.example.org");
  });

  it("tracks cookieless against the configured Matomo site", () => {
    initMatomo("https://matomo.example.org", "7");
    expect(window._paq).toEqual([
      ["disableCookies"],
      ["trackPageView"],
      ["enableLinkTracking"],
      ["setTrackerUrl", "https://matomo.example.org/matomo.php"],
      ["setSiteId", "7"],
    ]);
    expect(scripts().map((s) => s.src)).toEqual([
      "https://matomo.example.org/matomo.js",
    ]);
  });
});
