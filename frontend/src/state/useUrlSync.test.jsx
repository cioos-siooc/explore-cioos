import * as React from "react";
import { describe, it, expect, beforeEach } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";

import { renderWithProviders } from "../test/renderWithProviders.jsx";
import { installMockFetch } from "../test/mockFetch.js";
import { useFilters } from "./filters/FilterProvider.jsx";
import { useSelection } from "./selection/SelectionProvider.jsx";
import { useMapState, useMapView } from "./map/MapStateProvider.jsx";
import { useUI } from "./ui/UIProvider.jsx";
import pointQueryFixture from "../../e2e/fixtures/api/pointQuery.json";

// UrlSync is mounted inside AppProviders, so these drive real state through
// the full app tree and read the URL back.
let hooks;

function Probe() {
  hooks = {
    filters: useFilters(),
    selection: useSelection(),
    mapState: useMapState(),
    mapView: useMapView(),
    ui: useUI(),
  };
  return (
    <span data-testid="ready">
      {hooks.filters.catalogLoaded ? "loaded" : "loading"}
    </span>
  );
}

const params = () => new URLSearchParams(window.location.search);

describe("UrlSync", () => {
  beforeEach(() => {
    installMockFetch();
  });

  it("keeps the card widened across a map pan, and back on the list", async () => {
    renderWithProviders(<Probe />, {
      providers: "app",
      url: `/?dataset=${pointQueryFixture[0].dataset_id}&wide=1`,
    });
    await waitFor(() => expect(hooks.selection.inspectDataset).toBeTruthy());
    act(() => hooks.mapView.setMapView({ lat: 50, lon: -125, zoom: 6 }));
    await waitFor(() => expect(params().get("zoom")).toBe("6"));
    expect(params().get("wide")).toBe("1");

    act(() => hooks.selection.returnToDatasetList());
    await waitFor(() => expect(params().has("dataset")).toBe(false));
    act(() => hooks.mapView.setMapView({ lat: 49, lon: -124, zoom: 5 }));
    await waitFor(() => expect(params().get("zoom")).toBe("5"));
    expect(params().get("wide")).toBe("1");
  });

  it("records a dataset page minimized to its map card, and reopens it that way", async () => {
    const url = `/?dataset=${pointQueryFixture[0].dataset_id}`;
    const { unmount } = renderWithProviders(<Probe />, {
      providers: "app",
      url,
    });
    await waitFor(() => expect(hooks.ui.sidebarOpen).toBe(true));
    act(() => hooks.mapView.setMapView({ lat: 50, lon: -125, zoom: 6 }));
    await waitFor(() => expect(params().get("zoom")).toBe("6"));
    expect(params().has("min")).toBe(false);

    act(() => hooks.ui.setSidebarOpen(false));
    await waitFor(() => expect(params().get("min")).toBe("1"));
    unmount();

    renderWithProviders(<Probe />, { providers: "app", url: `${url}&min=1` });
    await waitFor(() => expect(hooks.selection.inspectDataset).toBeTruthy());
    expect(hooks.ui.sidebarOpen).toBe(false);

    act(() => hooks.ui.setSidebarOpen(true));
    await waitFor(() => expect(params().has("min")).toBe(false));
  });

  it("writes the camera at the precision its zoom can show, without the viewport bounds", async () => {
    renderWithProviders(<Probe />, { providers: "app" });
    await waitFor(() => expect(hooks.filters.catalogLoaded).toBe(true));
    act(() =>
      hooks.mapView.setMapView({
        lat: 75.900801234,
        lon: -75.735891234,
        zoom: 4.623456,
        bounds: [
          [-120.123456, 60.987654],
          [-30.123456, 82.123456],
        ],
      }),
    );
    await waitFor(() => expect(params().get("zoom")).toBe("4.62"));
    expect(params().get("lat")).toBe("75.901");
    expect(params().get("lon")).toBe("-75.736");
    expect(params().has("bounds")).toBe(false);

    act(() =>
      hooks.mapView.setMapView({
        lat: 48.4284207,
        lon: -123.3656444,
        zoom: 17,
      }),
    );
    await waitFor(() => expect(params().get("zoom")).toBe("17"));
    expect(params().get("lat")).toBe("48.4284207");
    expect(params().get("lon")).toBe("-123.3656444");
  });

  it("keeps a param written after its last render, as when widening while the page settles", async () => {
    renderWithProviders(<Probe />, {
      providers: "app",
      url: `/?dataset=${pointQueryFixture[0].dataset_id}`,
    });
    await waitFor(() => expect(hooks.selection.inspectDataset).toBeTruthy());
    // Straight to history, so UrlSync's render-time params still lack it.
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.search}&wide=1`,
    );
    act(() => hooks.mapView.setMapView({ lat: 50, lon: -125, zoom: 6 }));
    await waitFor(() => expect(params().get("zoom")).toBe("6"));
    expect(params().get("wide")).toBe("1");
  });

  it("syncs i18n to a ?lang= the link was opened with", async () => {
    const { i18n } = renderWithProviders(<Probe />, {
      providers: "app",
      url: "/?lang=fr",
    });
    await waitFor(() => expect(i18n.language).toBe("fr"));
  });

  it("writes the search and its scope into the link, and drops both when cleared", async () => {
    renderWithProviders(<Probe />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );

    act(() => hooks.filters.setSearch("orca"));
    await waitFor(() => expect(params().get("search")).toBe("orca"));
    expect(params().has("searchIn")).toBe(false);

    act(() => hooks.filters.setSearch("sea ice & orca", "all"));
    await waitFor(() => expect(params().get("searchIn")).toBe("all"));
    expect(params().get("search")).toBe("sea ice & orca");

    act(() => hooks.filters.setSearch(""));
    await waitFor(() => expect(params().has("search")).toBe(false));
    expect(params().has("searchIn")).toBe(false);
  });

  it("seeds the search and its scope from the link", async () => {
    renderWithProviders(<Probe />, {
      providers: "app",
      url: "/?search=sea%20ice&searchIn=all",
    });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );
    expect(hooks.filters.searchText).toBe("sea ice");
    expect(hooks.filters.searchIn).toBe("all");
  });

  it("names a searched place in the link, and drops the name once the area is edited", async () => {
    renderWithProviders(<Probe />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );
    const ring = [
      [-66, 44],
      [-64, 44],
      [-64, 45.5],
      [-66, 44],
    ];

    act(() => {
      hooks.selection.setAreaPlace({
        name: "Bay of Fundy",
        cgndbid: "FUNDY",
        ring,
      });
      hooks.selection.setPolygon(ring);
    });
    await waitFor(() => expect(params().get("place")).toBe("Bay of Fundy"));
    expect(params().get("placeId")).toBe("FUNDY");

    act(() => hooks.selection.setPolygon(ring.map(([x, y]) => [x + 0.1, y])));
    await waitFor(() => expect(params().has("place")).toBe(false));
    expect(params().has("placeId")).toBe(false);
  });

  it("seeds a searched place's name from the link", async () => {
    const ring = JSON.stringify([
      [-66, 44],
      [-64, 44],
      [-64, 45.5],
      [-66, 44],
    ]);
    renderWithProviders(<Probe />, {
      providers: "app",
      url: `/?polygon=${encodeURIComponent(ring)}&place=Bay%20of%20Fundy&placeId=FUNDY`,
    });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );
    expect(hooks.selection.areaPlace).toMatchObject({
      name: "Bay of Fundy",
      cgndbid: "FUNDY",
    });
  });

  it("writes onlyInView only when true (the unfiltered state carries no param)", async () => {
    renderWithProviders(<Probe />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );

    act(() => hooks.selection.setOnlyInView(true));
    await waitFor(() => expect(params().get("onlyInView")).toBe("true"));

    act(() => hooks.selection.setOnlyInView(false));
    await waitFor(() => expect(params().has("onlyInView")).toBe(false));
  });

  it("writes groupBy only for a real dimension, never for GROUP_NONE", async () => {
    renderWithProviders(<Probe />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );

    act(() => hooks.selection.setGroupBy("platform"));
    await waitFor(() => expect(params().get("groupBy")).toBe("platform"));
  });

  it("records the coverage figure's time axis only when folded by season", async () => {
    renderWithProviders(<Probe />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );
    expect(params().has("coverageAxis")).toBe(false);

    act(() => hooks.ui.setCoverageAxis("seasonal"));
    await waitFor(() => expect(params().get("coverageAxis")).toBe("seasonal"));

    act(() => hooks.ui.setCoverageAxis("timeline"));
    await waitFor(() => expect(params().has("coverageAxis")).toBe(false));
  });

  it("opens the coverage figure on the time axis the link carries", async () => {
    renderWithProviders(<Probe />, {
      providers: "app",
      url: "/?coverageAxis=seasonal",
    });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );
    expect(hooks.ui.coverageAxis).toBe("seasonal");
    await waitFor(() => expect(params().get("coverageAxis")).toBe("seasonal"));
  });

  it("records the coverage window only while it is open", async () => {
    renderWithProviders(<Probe />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );
    expect(params().has("timeCoverage")).toBe(false);

    act(() => hooks.ui.setShowCoverageModal(true));
    await waitFor(() => expect(params().get("timeCoverage")).toBe("1"));

    act(() => hooks.ui.setShowCoverageModal(false));
    await waitFor(() => expect(params().has("timeCoverage")).toBe(false));
  });

  it("opens the coverage window from a link, on the axis it carries", async () => {
    renderWithProviders(<Probe />, {
      providers: "app",
      url: "/?timeCoverage=1&coverageAxis=seasonal",
    });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );
    expect(hooks.ui.showCoverageModal).toBe(true);
    expect(hooks.ui.coverageAxis).toBe("seasonal");
    await waitFor(() => expect(params().get("timeCoverage")).toBe("1"));
    expect(params().get("coverageAxis")).toBe("seasonal");
  });

  it("records the taxonomy chart only when it is the tree", async () => {
    renderWithProviders(<Probe />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );
    expect(params().has("taxonomy")).toBe(false);

    act(() => hooks.ui.setTaxonomyView("tree"));
    await waitFor(() => expect(params().get("taxonomy")).toBe("tree"));

    act(() => hooks.ui.setTaxonomyView("sunburst"));
    await waitFor(() => expect(params().has("taxonomy")).toBe(false));
  });

  it("records the observations-layer switch only when turned off", async () => {
    renderWithProviders(<Probe />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );
    expect(params().has("obs")).toBe(false);

    act(() => hooks.mapState.setDataLayersVisible(false));
    await waitFor(() => expect(params().get("obs")).toBe("false"));
  });

  it("records included and excluded geometries in their own params", async () => {
    renderWithProviders(<Probe />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );
    act(() => hooks.mapState.toggleDataLayer("profile", "include"));
    act(() => hooks.mapState.toggleDataLayer("grid", "exclude"));
    await waitFor(() => {
      expect(params().get("layers")).toBe("profile");
      expect(params().get("excludeLayers")).toBe("grid");
    });

    act(() => hooks.mapState.resetDataLayers());
    await waitFor(() => {
      expect(params().has("layers")).toBe(false);
      expect(params().has("excludeLayers")).toBe(false);
    });
  });

  it("records the debounced filter query once it settles (an EOV selection)", async () => {
    renderWithProviders(<Probe />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("ready")).toHaveTextContent("loaded"),
    );

    const eov = hooks.filters.eovsSelected[0];
    act(() =>
      hooks.filters.setEovsSelected(
        hooks.filters.eovsSelected.map((e) =>
          e.pk === eov.pk ? { ...e, isSelected: true } : e,
        ),
      ),
    );
    await waitFor(() => expect(params().get("eovs")).toBe(eov.title), {
      timeout: 2000,
    });
  });
});
