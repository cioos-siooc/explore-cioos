import { expect, test } from "../support/test.js";
import { openApp } from "../support/appPage.js";
import { DEFAULT_VIEW, VIEWPORTS } from "../support/constants.js";

test.use({ viewport: VIEWPORTS.mobile });

test.describe("the phone layout", () => {
  test("leads with the map and keeps the list away", async ({ page }) => {
    await openApp(page);
    await expect(page.getByTestId("map-container")).toBeVisible();
    await expect(page.getByTestId("sidebar-datasets")).toHaveAttribute(
      "data-expanded",
      "false",
    );
  });

  test("never scrolls sideways", async ({ page }) => {
    await openApp(page);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow, "the page scrolls horizontally").toBeLessThanOrEqual(0);
  });

  test("opens the datasets list as a full-screen sheet", async ({ page }) => {
    await openApp(page);
    await page.getByTestId("topbar-datasets-button").click();

    const sidebar = page.getByTestId("sidebar");
    await expect(sidebar).toBeVisible();

    const [sheet, viewport] = await Promise.all([
      sidebar.boundingBox(),
      page.viewportSize(),
    ]);
    expect(sheet.width).toBeGreaterThan(viewport.width * 0.9);
  });

  test("opens filters as a full-screen sheet", async ({ page }) => {
    await openApp(page);
    await page.getByTestId("topbar-filters-button").click();

    const modal = page.getByTestId("filters-modal");
    await expect(modal).toBeVisible();
    const dialog = await modal.locator(".modal-content").boundingBox();
    expect(dialog.width).toBeGreaterThan(page.viewportSize().width * 0.9);
  });

  test("closes a sheet on Back, keeping what was chosen in it", async ({
    page,
  }) => {
    await openApp(page);
    await page.getByTestId("topbar-filters-button").click();
    await page.locator('[data-filter-name="oceanVariablesFiltername"]').click();
    await page.getByTestId("filter-option").first().click();
    await expect(page).toHaveURL(/eovs=/);

    await page.goBack();

    await expect(page.getByTestId("filters-modal")).toHaveCount(0);
    await expect(page.getByTestId("map-container")).toBeVisible();
    await expect(page).toHaveURL(/eovs=/);
  });

  test("puts a sheet away when dragged down by its header", async ({
    page,
  }) => {
    await openApp(page);
    await page.getByTestId("topbar-datasets-button").click();
    const sheet = page.getByTestId("sidebar-datasets");
    await expect(sheet).toHaveAttribute("data-expanded", "true");
    // Risen all the way, so the header is where it was measured.
    await expect(sheet).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");

    const header = await sheet.locator(".datasetsHeader").boundingBox();
    const x = header.x + header.width / 3;
    const y = header.y + header.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 300, { steps: 10 });
    await page.mouse.up();

    await expect(sheet).toHaveAttribute("data-expanded", "false");
  });

  test("keeps the top controls reachable", async ({ page }) => {
    await openApp(page);
    const bar = await page.getByTestId("top-bar").boundingBox();
    expect(bar.x).toBeGreaterThanOrEqual(0);
    expect(bar.x + bar.width).toBeLessThanOrEqual(
      page.viewportSize().width + 1,
    );
  });
});

test("names every quick filter on its button, and still fits the width", async ({
  page,
}) => {
  await openApp(page);
  const row = page.getByTestId("quick-filters");
  for (const [testId, caption] of [
    ["quick-filter-area", "Draw area"],
    ["quick-filter-in-view", "In view"],
    ["quick-filter-realtime", "Real-time"],
  ]) {
    await expect(
      row.getByTestId(testId).locator(".quickFilterCaption"),
    ).toHaveText(caption);
    await expect(
      row.getByTestId(testId).locator(".quickFilterCaption"),
    ).toBeVisible();
  }
  await expect(row.getByTestId("quick-filter-reset")).toHaveAccessibleName(
    /clear all filters/i,
  );
  const tops = await row
    .locator(".quickFilterButton")
    .evaluateAll((buttons) =>
      buttons.map((b) => b.getBoundingClientRect().top),
    );
  expect(new Set(tops).size, "the quick filters wrap").toBe(1);

  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow, "the page scrolls horizontally").toBeLessThanOrEqual(0);
});

test.describe("the record preview on a phone", () => {
  const DATASET = "HakaiADCPTimeSeriesProfileProvisional";
  const RECORD = "STATION_001-21/05/20-23:01:41";
  const PREVIEW = {
    table: {
      columnNames: ["depth", "time", "SVELCV01", "profile"],
      columnTypes: ["float", "String", "float", "String"],
      columnUnits: ["m", "UTC", "m s-1", null],
      rows: Array.from({ length: 12 }, (_, i) => [
        i + 1,
        `2021-05-20T23:0${i % 10}:41Z`,
        1478 + i,
        RECORD,
      ]),
    },
  };

  test("fills the screen and leads with the plot, settings behind the gear in its corner", async ({
    page,
  }) => {
    await page.route("**/preview?*", (route) =>
      route.fulfill({ json: PREVIEW }),
    );
    await openApp(
      page,
      `dataset=${DATASET}&preview=${encodeURIComponent(RECORD)}`,
    );

    const dialog = page.locator(".dataPreviewModal .modal-content");
    const plot = page.locator(".datasetPreviewPlotColumn");
    await expect(plot.locator(".main-svg").first()).toBeVisible();

    const viewport = page.viewportSize();
    expect((await dialog.boundingBox()).width).toBe(viewport.width);
    expect((await plot.boundingBox()).width).toBeGreaterThan(
      viewport.width * 0.85,
    );

    const settings = page.getByRole("button", {
      name: "Plot settings",
      exact: true,
    });
    await expect(settings).toHaveAttribute("aria-expanded", "false");
    const firstSetting = page
      .locator("#datasetPreviewParamsPane .controlRow")
      .first();
    await expect(firstSetting).toBeHidden();
    await settings.click();
    await expect(firstSetting).toBeInViewport();

    const overflow = await dialog.evaluate(
      (el) => el.scrollWidth - el.clientWidth,
    );
    expect(overflow, "the preview scrolls sideways").toBeLessThanOrEqual(0);
  });
});

// Landscape phones miss the width rung but are too short for floating chrome.
test.describe("a phone held landscape", () => {
  test.use({ viewport: { width: 844, height: 390 } });

  test("gets the full-screen datasets sheet with rows in it", async ({
    page,
  }) => {
    await openApp(page);
    await page.getByTestId("topbar-datasets-button").click();

    const sidebar = page.getByTestId("sidebar");
    const sheet = await sidebar.boundingBox();
    expect(sheet.width).toBeGreaterThan(page.viewportSize().width * 0.9);
    await expect(sidebar.getByTestId("dataset-card").first()).toBeInViewport();
  });

  test("keeps the filters footer on screen", async ({ page }) => {
    await openApp(page);
    await page.getByTestId("topbar-filters-button").click();

    // Clear all hides until a filter is set; the count is always there.
    await expect(
      page.getByTestId("filters-modal").getByTestId("filters-panel-count"),
    ).toBeInViewport();
  });
});

for (const lang of ["en", "fr"]) {
  test(`keeps all five quick filters on one row in ${lang}`, async ({
    page,
  }) => {
    const view = DEFAULT_VIEW.replace("lang=en", `lang=${lang}`);
    const polygon = "[[-66,44],[-64,44],[-64,45.5],[-66,44]]";
    await page.goto(`/${view}&polygon=${polygon}`);
    const buttons = page
      .getByTestId("quick-filters")
      .locator(".quickFilterButton");
    await expect(buttons).toHaveCount(5);
    for (const width of [320, 375, 390, 540, 700]) {
      await page.setViewportSize({ width, height: 844 });
      const boxes = await buttons.evaluateAll((items) =>
        items.map((item) => ({
          ...item.getBoundingClientRect().toJSON(),
          iconWidth: item.querySelector("svg").getBoundingClientRect().width,
          caption: item
            .querySelector(".quickFilterCaption")
            .getBoundingClientRect()
            .toJSON(),
        })),
      );
      expect(new Set(boxes.map((box) => box.top)).size).toBe(1);
      let previousRight = 0;
      for (const box of boxes) {
        expect(box.iconWidth).toBeGreaterThan(0);
        expect(box.caption.top).toBeGreaterThan(box.bottom);
        expect(box.caption.left).toBeGreaterThanOrEqual(previousRight);
        expect(box.caption.right).toBeLessThanOrEqual(width);
        expect(box.caption.height).toBeLessThanOrEqual(30);
        previousRight = box.caption.right;
        expect(box.width).toBeGreaterThan(0);
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
      }
    }
  });
}
