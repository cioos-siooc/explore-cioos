import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithProviders } from "../../test/renderWithProviders.jsx";
import { installMockFetch } from "../../test/mockFetch.js";
import { MOBILE_WIDTH, setViewportWidth } from "../../test/viewport.js";
import pointQueryFixture from "../../../e2e/fixtures/api/pointQuery.json";

// Real map behaviour is e2e-only (see src/test/stubs/maplibre.js); this tests
// the chrome around the map composing from the provider stack.
vi.mock("../Map/Map.jsx", () => ({
  default: () => <div data-testid="mock-map" />,
}));

import AppShell from "./AppShell.jsx";
import { useMapState } from "../../state/map/MapStateProvider.jsx";
import { useFilters } from "../../state/filters/FilterProvider.jsx";

let latestMap;
function MapStateProbe() {
  latestMap = useMapState();
  return null;
}

let latestFilters;
function FiltersProbe() {
  latestFilters = useFilters();
  return null;
}

describe("AppShell (composition)", () => {
  beforeEach(() => {
    installMockFetch();
  });

  it("renders the full shell once the catalog and results have loaded", async () => {
    renderWithProviders(<AppShell />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("mock-map")).toBeInTheDocument(),
    );
    await waitFor(() => {
      expect(screen.getByTestId("sidebar-toggle-count")).toHaveTextContent(
        String(pointQueryFixture.length),
      );
    });
  });

  it("states the selection count inside the Download button, not beside it", async () => {
    // A returning visitor: the intro's modal would hide the page behind it.
    window.localStorage.setItem("cde.introSeen", "true");
    renderWithProviders(<AppShell />, { providers: "app" });
    const footer = await screen.findByTestId("sidebar-footer");
    const button = screen.getByRole("button", { name: /Download/ });
    expect(button).toHaveTextContent("0 selected");
    expect(button).toBeDisabled();
    expect(footer.textContent.match(/selected/g)).toHaveLength(1);
  });

  it("opens the dataset list and, from it, a dataset's own page — Sidebar, DatasetsTable, SelectionProvider and DatasetInspector working together", async () => {
    const user = userEvent.setup();
    // Phone width: the sidebar starts collapsed and opens only from the top bar.
    setViewportWidth(MOBILE_WIDTH);
    // A returning visitor: jsdom doesn't stop clicks behind the intro, and its
    // headings would pollute the query below.
    window.localStorage.setItem("cde.introSeen", "true");
    renderWithProviders(<AppShell />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("mock-map")).toBeInTheDocument(),
    );

    const panel = screen.getByTestId("sidebar-datasets");
    expect(panel).toHaveAttribute("data-expanded", "false");
    await user.click(screen.getByTestId("topbar-datasets-button"));
    await waitFor(() => expect(panel).toHaveAttribute("data-expanded", "true"));

    const cards = await screen.findAllByTestId(
      "dataset-card",
      {},
      { timeout: 3000 },
    );
    const card = cards[0];
    // The list may sort, so don't assume fixture[0].
    const firstCardTitle = card.querySelector(".datasetCardTitle")?.textContent;
    expect(firstCardTitle).toBeTruthy();
    await user.click(card);

    await waitFor(() => {
      expect(
        new URL(window.location.href).searchParams.get("dataset"),
      ).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
        firstCardTitle,
      );
    });
  });

  it("closes a dataset page and the sidebar from the banner's close button", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("cde.introSeen", "true");
    renderWithProviders(<AppShell />, {
      providers: "app",
      url: `/?dataset=${pointQueryFixture[0].dataset_id}`,
    });
    await screen.findByTestId("sidebar-back", {}, { timeout: 3000 });
    await user.click(screen.getByTestId("sidebar-close-dataset"));
    expect(screen.getByTestId("sidebar-datasets")).toHaveAttribute(
      "data-expanded",
      "false",
    );
    await waitFor(() =>
      expect(
        new URL(window.location.href).searchParams.get("dataset"),
      ).toBeNull(),
    );
    expect(screen.queryByTestId("dataset-map-card")).toBeNull();
  });

  it("keeps a dataset page the search excludes, saying so, with a way back", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("cde.introSeen", "true");
    renderWithProviders(<AppShell />, {
      providers: "app",
      url: `/?dataset=${pointQueryFixture[0].dataset_id}`,
    });
    await screen.findByTestId("sidebar-back", {}, { timeout: 3000 });
    // The keyed /pointQuery fixture for this search leaves the dataset out.
    await user.keyboard("{Control>}k{/Control}");
    await user.type(
      await screen.findByTestId("filter-search-input"),
      "temperature",
    );
    await user.click(
      await screen.findByRole("option", {
        name: /Titles matching “temperature”/,
      }),
    );
    await screen.findByText(
      "This dataset doesn't match your current filters.",
      {},
      { timeout: 3000 },
    );
    // The palette stays open for more picks; the page is behind its backdrop.
    await user.keyboard("{Escape}{Escape}");
    await user.click(
      await screen.findByRole("button", { name: "Back to results" }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("sidebar-back")).toBeNull(),
    );
  });

  it("the Datasets button opens the list with focus on its first card", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("cde.introSeen", "true");
    renderWithProviders(<AppShell />, { providers: "app" });
    await user.click(await screen.findByTestId("topbar-datasets-button"));
    await waitFor(
      () =>
        expect(
          screen
            .getAllByTestId("dataset-card")[0]
            .querySelector("button.datasetCardTitle"),
        ).toHaveFocus(),
      { timeout: 3000 },
    );
    await user.keyboard("{ArrowDown}");
    expect(
      screen
        .getAllByTestId("dataset-card")[1]
        .querySelector("button.datasetCardTitle"),
    ).toHaveFocus();
  });

  it("comes back from a dataset page to the same page of the list", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("cde.introSeen", "true");
    renderWithProviders(<AppShell />, { providers: "app" });
    await user.click(await screen.findByTestId("topbar-datasets-button"));
    await screen.findAllByTestId("dataset-card", {}, { timeout: 3000 });
    await user.click(
      await screen.findByRole(
        "button",
        { name: "Next page" },
        { timeout: 3000 },
      ),
    );
    const firstTitle = () =>
      screen
        .getAllByTestId("dataset-card")[0]
        .querySelector(".datasetCardTitle").textContent;
    const pageTwoTitle = firstTitle();

    await user.click(screen.getAllByTestId("dataset-card")[0]);
    await user.click(await screen.findByTestId("sidebar-back"));
    await waitFor(() =>
      expect(screen.queryByTestId("sidebar-back")).toBeNull(),
    );
    expect(firstTitle()).toBe(pageTwoTitle);
  });

  it("swaps the list for placeholders until results answer an edited filter", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("cde.introSeen", "true");
    renderWithProviders(
      <>
        <AppShell />
        <FiltersProbe />
      </>,
      { providers: "app" },
    );
    await user.click(await screen.findByTestId("topbar-datasets-button"));
    const list = (await screen.findAllByTestId("dataset-card"))[0].closest(
      ".datasetsPanelList",
    );
    await waitFor(() => expect(list).toBeVisible());

    act(() => latestFilters.setStartDepth(10));
    expect(list).not.toBeVisible();
    expect(
      screen.getByTestId("datasets-panel").querySelector(".cioosSpinner"),
    ).toBeInTheDocument();

    await waitFor(() => expect(list).toBeVisible(), { timeout: 3000 });
    expect(screen.queryByTestId("skeleton")).toBeNull();
  });

  describe("a minimized dataset page", () => {
    // Regression: the Datasets button dropped the minimized dataset on the
    // way to the list, leaving no way back to its page.
    async function minimize() {
      const user = userEvent.setup();
      window.localStorage.setItem("cde.introSeen", "true");
      const row = pointQueryFixture[0];
      renderWithProviders(
        <>
          <AppShell />
          <MapStateProbe />
        </>,
        { providers: "app", url: `/?dataset=${row.dataset_id}` },
      );
      await screen.findByTestId("sidebar-back", {}, { timeout: 3000 });
      await user.click(screen.getByTestId("sidebar-collapse"));
      const card = await screen.findByTestId("dataset-map-card");
      return { user, row, card };
    }

    it("stands in for the page on the map, named by its dataset", async () => {
      const { row, card } = await minimize();
      expect(screen.getByTestId("sidebar-datasets")).toHaveAttribute(
        "data-expanded",
        "false",
      );
      expect(card).toHaveAccessibleName(row.title);
    });

    it.each([
      ["the card's Details button", "dataset-map-card-details"],
      ["the top bar's Datasets button", "topbar-datasets-button"],
    ])("comes back as it was left from %s", async (_, testId) => {
      const { user } = await minimize();
      await user.click(screen.getByTestId(testId));
      expect(screen.getByTestId("sidebar-datasets")).toHaveAttribute(
        "data-expanded",
        "true",
      );
      expect(screen.getByTestId("sidebar-back")).toBeInTheDocument();
      expect(screen.queryByTestId("dataset-map-card")).toBeNull();
    });

    // Regression: a map click parked the card off screen for the "what's
    // here" card, which never opens while a dataset is, leaving neither.
    it("stays on screen after a map click", async () => {
      const { card } = await minimize();
      act(() => latestMap.setFeatureQuery({ nonce: 1, lngLat: [0, 0] }));
      expect(card).toBeVisible();
      expect(card).not.toHaveClass("parked");
    });

    it("sits in the corner, clear of the top bar, in place of the quick filters", async () => {
      const { card } = await minimize();
      expect(card).toHaveClass("corner");
      expect(screen.getByTestId("top-bar")).not.toContainElement(card);
      expect(screen.queryByTestId("quick-filters")).toBeNull();
    });

    it("hangs under the header on a phone", async () => {
      setViewportWidth(MOBILE_WIDTH);
      const { card } = await minimize();
      expect(card).not.toHaveClass("corner");
      expect(screen.getByTestId("top-bar")).toContainElement(card);
    });

    it("is where a phone opens a dataset, the page one tap away", async () => {
      setViewportWidth(MOBILE_WIDTH);
      window.localStorage.setItem("cde.introSeen", "true");
      const row = pointQueryFixture[0];
      renderWithProviders(<AppShell />, {
        providers: "app",
        url: `/?dataset=${row.dataset_id}`,
      });
      const card = await screen.findByTestId(
        "dataset-map-card",
        {},
        { timeout: 3000 },
      );
      expect(card).toHaveAccessibleName(row.title);
      expect(screen.getByTestId("sidebar-datasets")).toHaveAttribute(
        "data-expanded",
        "false",
      );
    });

    it("is left for good from the card's close button", async () => {
      const { user } = await minimize();
      await user.click(screen.getByTestId("dataset-map-card-close"));
      expect(screen.queryByTestId("dataset-map-card")).toBeNull();
      await waitFor(() =>
        expect(
          new URL(window.location.href).searchParams.get("dataset"),
        ).toBeNull(),
      );
    });
  });

  it("opening the Filters modal shows the filter panel", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppShell />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("mock-map")).toBeInTheDocument(),
    );

    const filtersButton = await screen.findByTestId("topbar-filters-button");
    await user.click(filtersButton);
    await waitFor(() => {
      expect(
        document.querySelector(".filtersPanel, .filtersPanelBody"),
      ).toBeTruthy();
    });
  });

  it("opens the selection help modal from the sidebar footer's hint", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppShell />, { providers: "app" });
    await waitFor(() =>
      expect(screen.getByTestId("mock-map")).toBeInTheDocument(),
    );

    expect(screen.queryByTestId("selection-help-modal")).toBeNull();
    await user.click(screen.getByTestId("sidebar-selection-help"));
    expect(
      await screen.findByTestId("selection-help-modal"),
    ).toBeInTheDocument();
  });

  it("shows the API error banner when a catalog fetch fails", async () => {
    installMockFetch();
    const realFetch = global.fetch;
    global.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/datasets")) {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return realFetch(input, init);
    };
    renderWithProviders(<AppShell />, { providers: "app" });
    await waitFor(() => {
      expect(
        document.querySelector(".apiErrorBanner, [class*=ErrorBanner]"),
      ).toBeTruthy();
    });
  });

  it("names the API's error message when it rejects a catalog request", async () => {
    installMockFetch();
    const realFetch = global.fetch;
    global.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/datasets")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: 'column "title" does not exist' }),
            { status: 500 },
          ),
        );
      }
      return realFetch(input, init);
    };
    renderWithProviders(<AppShell />, { providers: "app" });
    expect(
      await screen.findByText(
        "The data service rejected the request, so filters and datasets could not be loaded.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('column "title" does not exist'),
    ).toBeInTheDocument();
  });

  it("shows the API error banner and a load-failed list when /pointQuery fails", async () => {
    installMockFetch();
    const realFetch = global.fetch;
    global.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/pointQuery")) {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return realFetch(input, init);
    };
    renderWithProviders(<AppShell />, { providers: "app" });
    expect(
      await screen.findByText(
        "The data service is not responding, so the dataset list could not be loaded.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("No datasets match your search."),
    ).not.toBeInTheDocument();
  });
});

describe("AppShell deployment notices", () => {
  const notice = { id: "beta", en: "This is a beta version.", fr: "Bêta." };

  let served;
  function serveNotices(notices) {
    served = 0;
    installMockFetch();
    const realFetch = global.fetch;
    global.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.endsWith("/notices.json")) {
        served += 1;
        return Promise.resolve(Response.json(notices));
      }
      return realFetch(input, init);
    };
  }

  it("shows the notice in the About window, not as a toast over it", async () => {
    serveNotices([notice]);
    renderWithProviders(<AppShell />, { providers: "app" });
    expect(
      await screen.findByText(notice.en, { selector: ".introNotices p" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("notice-toast")).not.toBeInTheDocument();
  });

  it("toasts a returning visitor and remembers when it is closed", async () => {
    const user = userEvent.setup();
    serveNotices([notice]);
    window.localStorage.setItem("cde.introSeen", "true");
    const { unmount } = renderWithProviders(<AppShell />, {
      providers: "app",
    });
    const toast = await screen.findByTestId("notice-toast");
    expect(toast).toHaveTextContent(notice.en);

    await user.click(screen.getByRole("button", { name: "Close notice" }));
    expect(screen.queryByTestId("notice-toast")).not.toBeInTheDocument();
    expect(
      JSON.parse(window.localStorage.getItem("cde.dismissedNotices")),
    ).toEqual(["beta"]);

    unmount();
    renderWithProviders(<AppShell />, { providers: "app" });
    await waitFor(() => expect(served).toBe(2));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByTestId("notice-toast")).not.toBeInTheDocument();
  });

  it("brings an everyVisit notice back on the next page load", async () => {
    const user = userEvent.setup();
    serveNotices([{ ...notice, everyVisit: true }]);
    window.localStorage.setItem("cde.introSeen", "true");
    const { unmount } = renderWithProviders(<AppShell />, {
      providers: "app",
    });
    await screen.findByTestId("notice-toast");

    await user.click(screen.getByRole("button", { name: "Close notice" }));
    expect(screen.queryByTestId("notice-toast")).not.toBeInTheDocument();
    expect(
      JSON.parse(window.localStorage.getItem("cde.dismissedNotices") ?? "[]"),
    ).toEqual([]);

    unmount();
    renderWithProviders(<AppShell />, { providers: "app" });
    expect(await screen.findByTestId("notice-toast")).toHaveTextContent(
      notice.en,
    );
  });
});
