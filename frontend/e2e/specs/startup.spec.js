import en from "../../src/locales/en/translation.json" with { type: "json" };
import fr from "../../src/locales/fr/translation.json" with { type: "json" };
import { expect, test } from "../support/test.js";
import { waitForMapReady } from "../support/appPage.js";

for (const [lang, labels] of Object.entries({ en, fr })) {
  test(`shows the ${lang} brand and starts the catalog before React without refetching`, async ({
    page,
  }) => {
    // The screenshot fixture normally serves empty fonts.
    await page.route("**/quicksand-latin-*-normal.woff2", (route) =>
      route.continue(),
    );
    const bundle = Promise.withResolvers();
    await page.route("**/src/index.jsx*", async (route) => {
      await bundle.promise;
      await route.continue();
    });
    const requests = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/datasets")) requests.push(request);
    });
    await page.goto(`/?lang=${lang}`, { waitUntil: "commit" });
    try {
      const startup = page.locator("#startup");
      const dots = startup.locator(".cioosSpinnerNode");
      await expect(dots).toHaveCount(5);
      await expect(dots.first()).toHaveCSS("fill", "rgb(82, 167, 155)");
      await expect(startup.locator(".cioosLogoName")).toHaveText(
        labels.brandName,
      );
      await expect(startup.locator(".cioosLogoFullName")).toHaveText(
        labels.brandFullName,
      );
      await expect(startup.locator("li")).toHaveText([
        labels.mapUpdatingText,
        labels.legendLoadingText,
        labels.activityDatasetsText,
        labels.activityCatalogText,
      ]);
      const weights = () =>
        startup.evaluate(() => {
          return [...document.fonts]
            .filter(
              (font) => font.family === "Quicksand" && font.status === "loaded",
            )
            .map((font) => [font.weight, font.display])
            .sort();
        });
      await expect.poll(weights).toEqual([
        ["300", "block"],
        ["600", "block"],
      ]);
      await expect.poll(() => requests.length).toBe(1);
    } finally {
      bundle.resolve();
    }
    await waitForMapReady(page);
    await expect(page.locator("#startup")).toHaveCount(0);
    expect(requests).toHaveLength(1);
  });
}
