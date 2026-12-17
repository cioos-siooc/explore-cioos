import * as React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";

import { renderWithProviders } from "../../test/renderWithProviders.jsx";
import { installMockFetch } from "../../test/mockFetch.js";
import { useSelection } from "./SelectionProvider.jsx";
import { useMapState, useMapView } from "../map/MapStateProvider.jsx";
import { useFilters } from "../filters/FilterProvider.jsx";
import { erddapServerSlug } from "../../utilities.jsx";
import pointQueryFixture from "../../../e2e/fixtures/api/pointQuery.json";

let latest;
// So the suite can assert a narrowing reaches the map's queries.
let latestMapState;
let latestFilters;

function Probe() {
  latest = useSelection();
  latestMapState = { ...useMapState(), ...useMapView() };
  latestFilters = useFilters();
  return (
    <span data-testid="state">
      {latest.initialPointsQueryComplete ? "loaded" : "loading"}
    </span>
  );
}

async function renderLoaded(options) {
  renderWithProviders(<Probe />, { providers: "app", ...options });
  await waitFor(() =>
    expect(screen.getByTestId("state")).toHaveTextContent("loaded"),
  );
}

describe("SelectionProvider", () => {
  beforeEach(() => {
    installMockFetch();
  });

  it("translates titles returned by /pointQuery", async () => {
    await renderLoaded();
    expect(latest.pointsData).toHaveLength(pointQueryFixture.length);
    const row = latest.pointsData.find(
      (p) => p.dataset_id === pointQueryFixture[0].dataset_id,
    );
    expect(row.title).toBe(pointQueryFixture[0].title_translated.en);
  });

  it.each(["/", "/?lat=63&lon=-95&zoom=3&lang=en"])(
    "returns results while the catalog is still pending for %s",
    async (url) => {
      const catalog = Promise.withResolvers();
      const realFetch = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input, init) => {
          if (input.endsWith("/datasets")) await catalog.promise;
          return realFetch(input, init);
        }),
      );
      await renderLoaded({ url });
      expect(latestFilters.catalogLoaded).toBe(false);
      expect(latest.pointsData).toHaveLength(pointQueryFixture.length);
      catalog.resolve();
      await waitFor(() => expect(latestFilters.catalogLoaded).toBe(true));
    },
  );

  it("skips the unfiltered request when a link selects an ocean variable", async () => {
    await renderLoaded({ url: "/?eovs=oxygen" });
    const calls = globalThis.fetch.mock.calls.filter(([url]) =>
      new URL(url).pathname.endsWith("/pointQuery"),
    );
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0][0]).searchParams.get("eovs")).toBe("oxygen");
  });

  it("fetches /pointQuery once on a cold load, though the debounced filters renew the query", async () => {
    await renderLoaded();
    // Past the filters' 500 ms debounce, which hands back an equal query.
    await new Promise((resolve) => setTimeout(resolve, 700));
    const pointQueryCalls = globalThis.fetch.mock.calls.filter(([input]) =>
      (typeof input === "string" ? input : input.url).includes("/pointQuery"),
    );
    expect(pointQueryCalls).toHaveLength(1);
  });

  it("flags a failed /pointQuery instead of reporting no matches, and retries it", async () => {
    const realFetch = globalThis.fetch;
    let failing = true;
    vi.stubGlobal(
      "fetch",
      vi.fn((input, init) => {
        const url = typeof input === "string" ? input : input.url;
        if (failing && url.includes("/pointQuery")) {
          return Promise.resolve(
            new Response("<html>504</html>", { status: 504 }),
          );
        }
        return realFetch(input, init);
      }),
    );
    await renderLoaded();
    expect(latest.pointsError).toBe(true);
    expect(latest.pointsData).toHaveLength(0);

    failing = false;
    act(() => latest.retryPointQuery());
    await waitFor(() =>
      expect(latest.pointsData).toHaveLength(pointQueryFixture.length),
    );
    expect(latest.pointsError).toBe(false);
  });

  it("keeps the latest time-filtered results when an older request finishes last", async () => {
    await renderLoaded();
    vi.useFakeTimers();
    const fallbackFetch = globalThis.fetch;
    const pending = new Map();
    vi.stubGlobal(
      "fetch",
      vi.fn((input, init) => {
        const url = typeof input === "string" ? input : input.url;
        if (!url.includes("/pointQuery")) return fallbackFetch(input, init);
        const timeMin = new URL(url).searchParams.get("timeMin");
        return new Promise((resolve) => pending.set(timeMin, resolve));
      }),
    );

    try {
      act(() => latestFilters.setStartDate("2020-01-01"));
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(pending.has("2020-01-01")).toBe(true);

      act(() => latestFilters.setStartDate("2021-01-01"));
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(pending.has("2021-01-01")).toBe(true);

      await act(async () => {
        pending.get("2021-01-01")(
          new Response(JSON.stringify([pointQueryFixture[0]])),
        );
      });
      expect(latest.pointsData).toHaveLength(1);

      await act(async () => {
        pending.get("2020-01-01")(new Response(JSON.stringify([])));
      });
      expect(latest.pointsData).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves inspectDataset from a ?dataset=&server= share link", async () => {
    const fixtureRow = pointQueryFixture[0];
    const slug = erddapServerSlug(fixtureRow.erddap_url);
    await renderLoaded({
      url: `/?dataset=${fixtureRow.dataset_id}&server=${slug}`,
    });
    expect(latest.inspectDataset?.dataset_id).toBe(fixtureRow.dataset_id);
  });

  it("resolves a legacy ?dataset= link with no server param, on dataset_id alone", async () => {
    const fixtureRow = pointQueryFixture[0];
    await renderLoaded({ url: `/?dataset=${fixtureRow.dataset_id}` });
    expect(latest.inspectDataset?.dataset_id).toBe(fixtureRow.dataset_id);
  });

  it("leaves inspectDataset unresolved for an unknown dataset id", async () => {
    await renderLoaded({ url: "/?dataset=does-not-exist" });
    expect(latest.inspectDataset).toBeUndefined();
  });

  it("keeps an open dataset page when a filter excludes it, flagged out of the results", async () => {
    const fixtureRow = pointQueryFixture[0];
    await renderLoaded({ url: `/?dataset=${fixtureRow.dataset_id}` });
    expect(latest.inspectDatasetExcluded).toBe(false);

    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((input, init) => {
        const url = typeof input === "string" ? input : input.url;
        if (url.includes("/pointQuery?")) {
          return Promise.resolve(
            new Response(JSON.stringify(pointQueryFixture.slice(1))),
          );
        }
        return realFetch(input, init);
      }),
    );
    act(() => latestFilters.setStartDate("2020-01-01"));
    await waitFor(() =>
      expect(latest.pointsData).toHaveLength(pointQueryFixture.length - 1),
    );

    expect(latest.inspectDataset?.dataset_id).toBe(fixtureRow.dataset_id);
    expect(latest.inspectDatasetExcluded).toBe(true);
    expect(new URL(window.location.href).searchParams.get("dataset")).toBe(
      fixtureRow.dataset_id,
    );
  });

  it("goes back to the list entry a dataset page was opened from", async () => {
    await renderLoaded();
    const target = latest.pointsData[0];
    const entriesBefore = window.history.length;
    act(() => latest.setInspectDataset(target));
    await waitFor(() => expect(latest.inspectDataset?.pk).toBe(target.pk));
    expect(window.history.length).toBe(entriesBefore + 1);

    act(() => latest.returnToDatasetList());
    await waitFor(() => expect(latest.inspectDataset).toBeUndefined());
    expect(
      new URL(window.location.href).searchParams.get("dataset"),
    ).toBeNull();
    // Popped back to the list entry, not a new one stacked on the page's.
    expect(window.history.length).toBe(entriesBefore + 1);
    expect(window.history.state?.usr?.fromList).toBeFalsy();
  });

  it("closes a linked dataset page in place, with no list entry to go back to", async () => {
    const fixtureRow = pointQueryFixture[0];
    await renderLoaded({ url: `/?dataset=${fixtureRow.dataset_id}` });
    const entries = window.history.length;

    act(() => latest.returnToDatasetList());
    await waitFor(() => expect(latest.inspectDataset).toBeUndefined());
    expect(window.history.length).toBe(entries);
  });

  it("handleSelectDataset toggles a dataset into pointsToReview and counts it", async () => {
    await renderLoaded();
    const target = latest.pointsData[0];
    act(() => latest.handleSelectDataset(target));
    await waitFor(() => {
      expect(latest.pointsToReview.some((p) => p.pk === target.pk)).toBe(true);
      expect(latest.selectedPks.size).toBe(1);
    });
  });

  it("handleSelectDataset is a no-op for a Grid (metadata-only) dataset", async () => {
    await renderLoaded();
    const grid = {
      ...latest.pointsData[0],
      pk: 999999,
      cdm_data_type: "Grid",
    };
    act(() => latest.handleSelectDataset(grid));
    expect(latest.selectedPks.has(999999)).toBe(false);
    expect(latest.pointsToReview.some((p) => p.pk === 999999)).toBe(false);
  });

  it("sends the search to /pointQuery and the map as a filter, not a pk list", async () => {
    await renderLoaded();
    const realFetch = globalThis.fetch;
    const requested = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input, init) => {
        const url = typeof input === "string" ? input : input.url;
        if (url.includes("/pointQuery?")) {
          requested.push(new URL(url).searchParams);
        }
        return realFetch(input, init);
      }),
    );

    act(() => latestFilters.setSearch("sea ice", "all"));
    await waitFor(() =>
      expect(
        requested.some(
          (params) =>
            params.get("search") === "sea ice" &&
            params.get("searchIn") === "all",
        ),
      ).toBe(true),
    );
    const drawn = new URLSearchParams(latestMapState.mapQueryString);
    expect(drawn.get("search")).toBe("sea ice");
    expect(drawn.get("searchIn")).toBe("all");
    expect(drawn.get("datasetPKs")).toBeNull();

    act(() => latestFilters.setSearch(""));
    await waitFor(() =>
      expect(
        new URLSearchParams(latestMapState.mapQueryString).get("search"),
      ).toBeNull(),
    );
  });

  it("inViewCount counts the filtered datasets in view", async () => {
    // The fixture rows carry no bbox; give every one the same point so a
    // world-sized viewport has them all in view.
    const mockedFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/pointQuery/inView")) {
        const pks = pointQueryFixture.map((row) => row.pk);
        return new Response(JSON.stringify(pks), { status: 200 });
      }
      const response = await mockedFetch(input);
      if (!url.includes("/pointQuery")) return response;
      const rows = (await response.json()).map((row) => ({
        ...row,
        filtered_bbox_geojson: { type: "Point", coordinates: [-63, 44] },
      }));
      return new Response(JSON.stringify(rows), { status: 200 });
    });
    await renderLoaded();
    act(() =>
      latestMapState.setMapView((view) => ({
        ...view,
        bounds: [
          [-180, -90],
          [180, 90],
        ],
      })),
    );
    await waitFor(() =>
      expect(latest.inViewCount).toBe(latest.pointsData.length),
    );
  });

  it("the server's in-view answer overrides a bbox that merely overlaps the view", async () => {
    // Every row's bbox covers the view, as an OBIS dataset spread across an
    // ocean does; the server says only the first has a feature inside it.
    const mockedFetch = globalThis.fetch;
    const inViewPk = pointQueryFixture[0].pk;
    vi.stubGlobal("fetch", async (input) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/pointQuery/inView")) {
        return new Response(JSON.stringify([inViewPk]), { status: 200 });
      }
      const response = await mockedFetch(input);
      if (!url.includes("/pointQuery")) return response;
      const rows = (await response.json()).map((row) => ({
        ...row,
        filtered_bbox_geojson: {
          type: "Polygon",
          coordinates: [
            [
              [-140, 40],
              [-50, 40],
              [-50, 80],
              [-140, 80],
              [-140, 40],
            ],
          ],
        },
      }));
      return new Response(JSON.stringify(rows), { status: 200 });
    });
    await renderLoaded();
    act(() => latest.setOnlyInView(true));
    act(() =>
      latestMapState.setMapView((view) => ({
        ...view,
        bounds: [
          [-64, 44],
          [-63, 45],
        ],
      })),
    );

    await waitFor(() => expect(latest.inViewCount).toBe(1));
    expect(latest.filteredDatasets.map((row) => row.pk)).toEqual([inViewPk]);
  });

  it("\"only in view\" narrows the coverage figure's dataset list, not the map's", async () => {
    await renderLoaded();
    expect(latest.filteredDatasetPks).toBeUndefined();

    act(() => latest.setOnlyInView(true));
    // Asked for an empty list rather than left unnarrowed, so the figure
    // doesn't answer for datasets the filter just removed.
    await waitFor(() => expect(latest.filteredDatasetPks).toEqual([]));
    // The map deliberately ignores it, or every tile query would change per pan.
    expect(
      new URLSearchParams(latestMapState.mapQueryString).get("datasetPKs"),
    ).toBeNull();

    act(() => latest.setOnlyInView(false));
    await waitFor(() => expect(latest.filteredDatasetPks).toBeUndefined());
  });

  it("fetches a record preview once inspectRecordID is set on an inspected dataset", async () => {
    const fixtureRow = pointQueryFixture[0];
    await renderLoaded({ url: `/?dataset=${fixtureRow.dataset_id}` });
    act(() => latest.setInspectRecordID("STATION_001"));
    await waitFor(() => {
      expect(latest.showPreviewModal).toBe(true);
      expect(latest.recordLoading).toBe(false);
    });
    expect(latest.datasetPreview).toBeDefined();
  });

  const previewUrls = () =>
    fetch.mock.calls
      .map(([input]) => (typeof input === "string" ? input : input.url))
      .filter((url) => url.includes("/preview?"));

  it("an empty ?preview= opens the dataset's unnamed series", async () => {
    const fixtureRow = pointQueryFixture[0];
    await renderLoaded({ url: `/?dataset=${fixtureRow.dataset_id}&preview=` });
    await waitFor(() => {
      expect(latest.showPreviewModal).toBe(true);
      expect(latest.recordLoading).toBe(false);
    });
    expect(latest.inspectRecordID).toBe("");
    expect(previewUrls().at(-1)).toMatch(/&profile=(&|$)/);
  });

  it("a chosen profile rides the preview fetch as `at`", async () => {
    // A plot param that changes what is FETCHED rather than how it is drawn,
    // which is why the provider reads it at all.
    const fixtureRow = pointQueryFixture[0];
    await renderLoaded({
      url: `/?dataset=${fixtureRow.dataset_id}&preview=STATION_001&pstep=cast-1`,
    });
    await waitFor(() => expect(latest.recordLoading).toBe(false));
    expect(previewUrls().at(-1)).toContain("at=cast-1");
  });

  it("no chosen profile asks for the record exactly as it always did", async () => {
    const fixtureRow = pointQueryFixture[0];
    await renderLoaded({
      url: `/?dataset=${fixtureRow.dataset_id}&preview=STATION_001`,
    });
    await waitFor(() => expect(latest.recordLoading).toBe(false));
    expect(previewUrls().at(-1)).not.toContain("at=");
  });

  it("a row limit and a window end ride the preview fetch", async () => {
    const fixtureRow = pointQueryFixture[0];
    await renderLoaded({
      url: `/?dataset=${fixtureRow.dataset_id}&preview=STATION_001&prows=20000&pbefore=2024-03-01T00:00:00.000Z`,
    });
    await waitFor(() => expect(latest.recordLoading).toBe(false));
    expect(previewUrls().at(-1)).toContain("limit=20000");
    expect(previewUrls().at(-1)).toContain(
      "before=2024-03-01T00%3A00%3A00.000Z",
    );
  });

  it("an unknown row limit or a chosen profile is not sent as one", async () => {
    const fixtureRow = pointQueryFixture[0];
    await renderLoaded({
      url: `/?dataset=${fixtureRow.dataset_id}&preview=STATION_001&prows=999&pstep=cast-1&pbefore=2024-03-01T00:00:00.000Z`,
    });
    await waitFor(() => expect(latest.recordLoading).toBe(false));
    expect(previewUrls().at(-1)).not.toContain("limit=");
    expect(previewUrls().at(-1)).not.toContain("before=");
  });

  it("opening another record drops the profile and window end chosen for the previous one", async () => {
    // A cast id belongs to the station it came from; carried across, it names a
    // profile the new station never took and /preview answers NO_DATA.
    const fixtureRow = pointQueryFixture[0];
    await renderLoaded({
      url: `/?dataset=${fixtureRow.dataset_id}&preview=STATION_001&pstep=cast-1&pbefore=2024-03-01T00:00:00.000Z`,
    });
    await waitFor(() => expect(latest.recordLoading).toBe(false));

    act(() => latest.setInspectRecordID("STATION_002"));
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get("preview")).toBe(
        "STATION_002",
      ),
    );
    expect(new URLSearchParams(window.location.search).get("pstep")).toBeNull();
    expect(
      new URLSearchParams(window.location.search).get("pbefore"),
    ).toBeNull();
    await waitFor(() =>
      expect(previewUrls().at(-1)).toContain("profile=STATION_002"),
    );
    expect(previewUrls().at(-1)).not.toContain("at=");
  });

  it("a ?preview= naming no dataset keeps the modal closed", async () => {
    // The modal opens on inspectDataset AND inspectRecordID; a link carrying
    // only half of that must not open an empty dialog.
    await renderLoaded({ url: "/?preview=record-1" });
    expect(latest.showPreviewModal).toBe(false);
  });

  it("previews one period of a record, and drops it when the record reopens without one", async () => {
    const fixtureRow = pointQueryFixture[0];
    await renderLoaded({ url: `/?dataset=${fixtureRow.dataset_id}` });
    const period = { start: "2020-01-03", end: "2020-01-05" };
    act(() => latest.setInspectRecordID("STATION_001", { period }));
    await waitFor(() => expect(latest.inspectRecordPeriod).toEqual(period));
    expect(window.location.search).toContain("pperiod=2020-01-03%7E2020-01-05");
    const previewUrl = globalThis.fetch.mock.calls
      .map(([input]) => String(input))
      .find((url) => url.includes("/preview?"));
    expect(previewUrl).toContain(
      "&timeMin=2020-01-03T00:00:00Z&timeMax=2020-01-05T23:59:59Z",
    );

    act(() => latest.setInspectRecordID("STATION_001"));
    await waitFor(() => expect(latest.inspectRecordPeriod).toBeUndefined());
  });

  it("addDatasetsToSelection puts the named pks aside, ignoring one absent from the results", async () => {
    await renderLoaded();
    const target = latest.pointsData[0];
    // 888888 resolves to no row, so it is silently dropped like a Grid pk.
    act(() => latest.addDatasetsToSelection([target.pk, 888888]));
    await waitFor(() => {
      expect(latest.selectedPks.has(target.pk)).toBe(true);
    });
    expect(latest.selectedPks.has(888888)).toBe(false);
  });

  it("selectTrajectoryFromMap opens the dataset's page and selects the track", async () => {
    await renderLoaded();
    const target = latest.pointsData[0];
    act(() =>
      latest.selectTrajectoryFromMap(target.pk, "track-1", target.title),
    );
    await waitFor(() => {
      expect(latest.selectedTrajectory).toEqual({
        datasetPk: target.pk,
        datasetTitle: target.title,
        trajectoryId: "track-1",
      });
      expect(latest.inspectDataset?.pk).toBe(target.pk);
    });
  });

  it("re-clicking the already-selected track is a no-op, not a toggle", async () => {
    await renderLoaded();
    const target = latest.pointsData[0];
    act(() =>
      latest.selectTrajectoryFromMap(target.pk, "track-1", target.title),
    );
    await waitFor(() =>
      expect(latest.selectedTrajectory?.trajectoryId).toBe("track-1"),
    );

    const selectionBefore = latest.selectedTrajectory;
    act(() =>
      latest.selectTrajectoryFromMap(target.pk, "track-1", target.title),
    );
    // A toggle would have cleared it; the guard leaves it exactly as it was.
    expect(latest.selectedTrajectory).toBe(selectionBefore);
  });

  it("re-clicking the selected track elsewhere moves only the clicked area", async () => {
    await renderLoaded();
    const target = latest.pointsData[0];
    const first = { lngLat: [-63, 44], z: 7 };
    const second = { lngLat: [-62, 45], z: 8 };
    act(() =>
      latest.selectTrajectoryFromMap(target.pk, "track-1", target.title, first),
    );
    await waitFor(() => expect(latest.selectedTrajectory?.area).toBe(first));

    act(() =>
      latest.selectTrajectoryFromMap(
        target.pk,
        "track-1",
        target.title,
        second,
      ),
    );
    await waitFor(() =>
      expect(latest.selectedTrajectory).toEqual({
        datasetPk: target.pk,
        datasetTitle: target.title,
        trajectoryId: "track-1",
        area: second,
      }),
    );
  });

  it("restores a ?onMap= record once its dataset page resolves, and writes it back", async () => {
    const fixtureRow = pointQueryFixture[0];
    const slug = erddapServerSlug(fixtureRow.erddap_url);
    await renderLoaded({
      url: `/?dataset=${fixtureRow.dataset_id}&server=${slug}&onMap=station-7`,
    });
    await waitFor(() =>
      expect(latest.mappedRecord).toEqual({
        datasetPk: latest.inspectDataset.pk,
        recordId: "station-7",
      }),
    );
    expect(new URLSearchParams(window.location.search).get("onMap")).toBe(
      "station-7",
    );
  });

  it("clears the record shown on the map when the dataset page closes", async () => {
    await renderLoaded();
    const target = latest.pointsData[0];
    act(() => latest.setInspectDataset(target));
    await waitFor(() => expect(latest.inspectDataset?.pk).toBe(target.pk));
    act(() =>
      latest.setMappedRecord({ datasetPk: target.pk, recordId: "station-7" }),
    );
    await waitFor(() => expect(latest.mappedRecord).toBeDefined());

    act(() => latest.returnToDatasetList());
    await waitFor(() => expect(latest.mappedRecord).toBeUndefined());
  });
});
