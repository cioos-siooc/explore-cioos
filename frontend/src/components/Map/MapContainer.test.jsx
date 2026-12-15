import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";

import { renderWithProviders } from "../../test/renderWithProviders.jsx";
import { installMockFetch } from "../../test/mockFetch.js";
import { useMapState, useMapView } from "../../state/map/MapStateProvider.jsx";
import { useSelection } from "../../state/selection/SelectionProvider.jsx";
import pointQueryFixture from "../../../e2e/fixtures/api/pointQuery.json";

// Real map rendering is e2e territory; capturing Map's props lets these tests
// drive MapContainer's own callbacks without a map.
let latestMapProps;
let mapThrows = false;
vi.mock("./Map.jsx", () => ({
  default: (props) => {
    latestMapProps = props;
    if (mapThrows) throw new Error("WebGL2 is required to display this map.");
    return <div data-testid="mock-map" />;
  },
}));

import MapContainer from "./MapContainer.jsx";

const ROW = pointQueryFixture[0];

let latestMapState;
let latestSelection;
function Probe() {
  latestMapState = { ...useMapState(), ...useMapView() };
  latestSelection = useSelection();
  const { initialPointsQueryComplete } = latestSelection;
  return (
    <span data-testid="state">
      {initialPointsQueryComplete ? "ready" : "loading"}
    </span>
  );
}

async function renderReady() {
  const result = renderWithProviders(
    <>
      <MapContainer />
      <Probe />
    </>,
    { providers: "app" },
  );
  await waitFor(() =>
    expect(screen.getByTestId("state")).toHaveTextContent("ready"),
  );
  return result;
}

describe("MapContainer", () => {
  beforeEach(() => {
    installMockFetch();
    mapThrows = false;
  });

  it("keeps the app running when the map can't start, and ends the splash", async () => {
    mapThrows = true;
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    await renderReady();
    expect(screen.getByTestId("map-unavailable")).toHaveTextContent(
      "The map can't be shown",
    );
    expect(screen.getByTestId("state")).toBeInTheDocument();
    expect(latestMapState.firstPaintPending).toBe(false);
    consoleError.mockRestore();
  });

  it("renders Map with the provider state wired into its props", async () => {
    await renderReady();
    expect(screen.getByTestId("mock-map")).toBeInTheDocument();
    expect(latestMapProps.mapQueryString).toBeDefined();
    expect(typeof latestMapProps.onMarkerClick).toBe("function");
    expect(typeof latestMapProps.onFeatureQuery).toBe("function");
  });

  it("handleFeatureQuery records a click while a dataset is open, leaving the page open", async () => {
    await renderReady();
    latestSelection.setInspectDataset(ROW);
    await waitFor(() =>
      expect(latestSelection.inspectDataset?.pk).toBe(ROW.pk),
    );

    const query = {
      nonce: 1,
      lngLat: [0, 0],
      items: [{ kind: "observation" }],
    };
    latestMapProps.onFeatureQuery(query);

    await waitFor(() => expect(latestMapState.featureQuery).toBe(query));
    expect(latestSelection.inspectDataset?.pk).toBe(ROW.pk);
  });

  it("handleFeatureQuery replaces a clicked track's area with the newer click", async () => {
    await renderReady();
    latestSelection.selectTrajectoryFromMap(ROW.pk, "track-1", ROW.title, {
      lngLat: [1, 1],
      z: 7,
    });
    await waitFor(() =>
      expect(latestSelection.selectedTrajectory?.area).toBeDefined(),
    );

    latestMapProps.onFeatureQuery({ nonce: 2, lngLat: [0, 0], items: [] });

    await waitFor(() =>
      expect(latestSelection.selectedTrajectory?.area).toBeUndefined(),
    );
    expect(latestSelection.selectedTrajectory?.trajectoryId).toBe("track-1");
  });

  it("handleFeatureQuery does not touch the open dataset page for a null (cleared) query", async () => {
    await renderReady();
    latestSelection.setInspectDataset(ROW);
    await waitFor(() =>
      expect(latestSelection.inspectDataset?.pk).toBe(ROW.pk),
    );

    latestMapProps.onFeatureQuery(null);

    await waitFor(() => expect(latestMapState.featureQuery).toBeNull());
    expect(latestSelection.inspectDataset?.pk).toBe(ROW.pk);
  });

  it("onMarkerClick opens the dataset page immediately, replacing history", async () => {
    await renderReady();
    await latestMapProps.onMarkerClick(ROW.pk, 123);
    await waitFor(() =>
      expect(latestSelection.inspectDataset?.pk).toBe(ROW.pk),
    );
  });

  it("onMarkerClick pins its dataset in featureQuery, the same way a hex click does", async () => {
    await renderReady();
    const highlightQuery = {
      datasetPks: [ROW.pk],
      highlight: { type: "FeatureCollection", features: [] },
      nonce: 1,
      lngLat: [1, 2],
    };
    await latestMapProps.onMarkerClick(ROW.pk, 123, highlightQuery);
    await waitFor(() =>
      expect(latestMapState.featureQuery).toEqual(highlightQuery),
    );
  });

  it("onMarkerClick does nothing for a pk not in the current results", async () => {
    await renderReady();
    await latestMapProps.onMarkerClick(999999999, 123);
    expect(latestSelection.inspectDataset).toBeUndefined();
  });

  it("onMarkerClick highlights the resolved record when exactly one profile matches the point", async () => {
    const realFetch = global.fetch;
    global.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/datasetRecordsList")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ profiles: [{ profile_id: "profile-42" }] }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return realFetch(input, init);
    };

    await renderReady();
    await latestMapProps.onMarkerClick(ROW.pk, 123);

    await waitFor(() =>
      expect(latestSelection.highlightedRecord).toEqual({
        datasetPk: ROW.pk,
        profileId: "profile-42",
      }),
    );
  });

  it("onMarkerClick leaves highlightedRecord unset when the point resolves to more than one record", async () => {
    const realFetch = global.fetch;
    global.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/datasetRecordsList")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              profiles: [{ profile_id: "a" }, { profile_id: "b" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return realFetch(input, init);
    };

    await renderReady();
    await latestMapProps.onMarkerClick(ROW.pk, 123);
    await waitFor(() =>
      expect(latestSelection.inspectDataset?.pk).toBe(ROW.pk),
    );
    expect(latestSelection.highlightedRecord).toBeUndefined();
  });

  it("onMarkerClick reports rather than throws when the record lookup fails", async () => {
    const realFetch = global.fetch;
    global.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/datasetRecordsList")) {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return realFetch(input, init);
    };

    await renderReady();
    await expect(
      latestMapProps.onMarkerClick(ROW.pk, 123),
    ).resolves.not.toThrow();
    await waitFor(() =>
      expect(latestSelection.inspectDataset?.pk).toBe(ROW.pk),
    );
  });

  it("shows the map spinner while a data layer loads, not the basemap", async () => {
    await renderReady();
    act(() => latestMapProps.onFirstPaint());

    act(() => latestMapProps.setLoadingLayers(["bathymetry"]));
    expect(screen.queryByTestId("map-loading-spinner")).toBeNull();

    act(() => latestMapProps.setLoadingLayers(["bathymetry", "observations"]));
    expect(screen.getByTestId("map-loading-spinner")).toBeInTheDocument();

    act(() => latestMapProps.setLoadingLayers([]));
    expect(screen.queryByTestId("map-loading-spinner")).toBeNull();
  });

  it("hands a slow first load to the map indicator without marking the map ready", async () => {
    await renderReady();
    act(() => latestMapProps.setLoadingLayers(["basemap", "observations"]));
    await waitFor(() => expect(latestMapState.firstPaintPending).toBe(false), {
      timeout: 2500,
    });
    expect(latestMapState.mapLoaded).toBe(false);
    expect(screen.getByTestId("map-loading-spinner")).toBeInTheDocument();
  });

  it("leaves the first load to the splash", async () => {
    await renderReady();
    act(() => latestMapProps.setLoadingLayers(["observations"]));
    expect(latestMapState.firstPaintPending).toBe(true);
    expect(screen.queryByTestId("map-loading-spinner")).toBeNull();
  });
});
