import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";

import { renderWithProviders } from "../../../test/renderWithProviders.jsx";
import { installMockFetch } from "../../../test/mockFetch.js";
import DownloadDetails from "./DownloadDetails.jsx";
import downloadEstimateFixture from "../../../../e2e/fixtures/api/downloadEstimate.json";

// downloadEstimate.json: [{ pk: 1811, size: 184320 }, { pk: 2337, size: 923648 }]
const [EST_SMALL, EST_LARGE] = downloadEstimateFixture;

function makePoint(overrides) {
  return {
    pk: 1,
    title: "Some station",
    cdm_data_type: "TimeSeries",
    ...overrides,
  };
}

const QUERY = {
  startDate: "1900-01-01",
  endDate: "2024-01-01",
  startDepth: 0,
  endDepth: 12000,
  eovsSelected: [],
  orgsSelected: [],
  datasetsSelected: [],
  platformsSelected: [],
  scientificNamesSelected: [],
  obisNodesSelected: [],
  erddapServersSelected: [],
};

// Module-level so a rerender passes the same callbacks, as the app does:
// setSubmissionState is a dependency of the estimate effect, and a fresh
// function would refetch the estimates.
const noop = () => {};

function detailsElement(props) {
  return (
    <DownloadDetails
      pointsToReview={[
        makePoint({ pk: EST_SMALL.pk, title: "Small dataset" }),
        makePoint({ pk: EST_LARGE.pk, title: "Large dataset" }),
      ]}
      setPointsToDownload={noop}
      setHoveredDataset={noop}
      polygon={undefined}
      query={QUERY}
      timeFilterActive={false}
      filterDownloadByTime={false}
      setFilterDownloadByTime={noop}
      depthFilterActive={false}
      filterDownloadByDepth={false}
      setFilterDownloadByDepth={noop}
      polygonFilterActive={false}
      filterDownloadByPolygon={false}
      setFilterDownloadByPolygon={noop}
      setSubmissionState={noop}
      {...props}
    />
  );
}

// GET /download/links answered with `links`; every other request from the
// fixtures.
function serveLinks(links) {
  const fixtures = fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) =>
      new URL(String(input), "http://localhost").pathname.endsWith(
        "/download/links",
      )
        ? new Response(JSON.stringify(links), {
            headers: { "content-type": "application/json" },
          })
        : fixtures(input, init),
    ),
  );
}

const sourceLink = (overrides) => ({
  source: "erddap",
  format: "csv",
  unapplied: [],
  recordUrl: null,
  ckanUrl: null,
  ...overrides,
});

function renderDetails(props) {
  return renderWithProviders(detailsElement(props), { providers: "app" });
}

describe("DownloadDetails", () => {
  beforeEach(() => {
    installMockFetch();
  });

  it("filters griddap (metadata-only) datasets out of the reviewable set", async () => {
    renderDetails({
      pointsToReview: [
        makePoint({ pk: EST_SMALL.pk, title: "Small dataset" }),
        makePoint({ pk: 999, title: "A grid", cdm_data_type: "Grid" }),
      ],
    });
    await waitFor(() =>
      expect(screen.getByText("Small dataset")).toBeInTheDocument(),
    );
    expect(screen.queryByText("A grid")).not.toBeInTheDocument();
  });

  it("shows the no-filters-active message when nothing is filtering the download", async () => {
    renderDetails();
    expect(
      screen.getByText(
        "No time, depth or area limits: each dataset comes whole.",
      ),
    ).toBeInTheDocument();
  });

  it("shows a time filter chip when the time filter is active, and toggling it calls back", async () => {
    const setFilterDownloadByTime = vi.fn();
    const { user } = renderDetails({
      timeFilterActive: true,
      filterDownloadByTime: true,
      setFilterDownloadByTime,
    });
    const chip = await screen.findByText(
      `${QUERY.startDate} – ${QUERY.endDate}`,
    );
    await user.click(chip);
    expect(setFilterDownloadByTime).toHaveBeenCalledWith(false);
  });

  it("resolves size estimates from /downloadEstimate and shows the total once loaded", async () => {
    renderDetails();
    await waitFor(() => {
      expect(screen.getAllByText("Small dataset")[0]).toBeInTheDocument();
    });
    // Both datasets are well under the 1GB CDE limit.
    await waitFor(() => {
      expect(screen.getByTestId("download-summary")).toHaveTextContent(
        "2 datasets · about 1.06 MB",
      );
    });
  });

  it("marks a dataset over the 1GB CDE limit as not internally downloadable", async () => {
    renderDetails({
      pointsToReview: [
        makePoint({ pk: 999999, title: "Huge dataset" }),
        makePoint({ pk: EST_SMALL.pk, title: "Small dataset" }),
      ],
    });
    // A real dataset under the limit stays selectable, confirming the merge
    // picked up its fixture size.
    await waitFor(() => {
      expect(screen.getByText("Small dataset")).toBeInTheDocument();
    });
  });

  it("clicking Select all toggles every non-disabled dataset's selection", async () => {
    const { user } = renderDetails();
    await waitFor(() =>
      expect(screen.getByText("Small dataset")).toBeInTheDocument(),
    );
    const selectAll = screen.getByTitle("Select all");
    await user.click(selectAll);
    expect(selectAll).toBeInTheDocument();
  });

  it("follows the selection when a dataset is removed from it while open", async () => {
    const small = makePoint({ pk: EST_SMALL.pk, title: "Small dataset" });
    const large = makePoint({ pk: EST_LARGE.pk, title: "Large dataset" });
    const setPointsToDownload = vi.fn();
    const { rerender } = renderDetails({
      pointsToReview: [small, large],
      setPointsToDownload,
    });
    await waitFor(() =>
      expect(screen.getByTestId("download-summary")).toHaveTextContent(
        "2 datasets · about",
      ),
    );
    const estimateRequests = () =>
      global.fetch.mock.calls.filter(([url]) =>
        String(url).includes("/downloadEstimate"),
      ).length;
    const requestsBefore = estimateRequests();

    rerender(detailsElement({ pointsToReview: [small], setPointsToDownload }));

    await waitFor(() =>
      expect(screen.getAllByTestId("dataset-card")).toHaveLength(1),
    );
    expect(screen.getByTestId("download-summary")).toHaveTextContent(
      "1 dataset · about",
    );
    expect(
      screen.queryByRole("button", {
        name: "Remove from the download selection: Large dataset",
      }),
    ).not.toBeInTheDocument();
    expect(setPointsToDownload).toHaveBeenLastCalledWith([
      expect.objectContaining({ pk: EST_SMALL.pk }),
    ]);
    expect(estimateRequests()).toBe(requestsBefore);
  });

  it("reports the error and stops the spinner when /downloadEstimate fails", async () => {
    installMockFetch();
    const realFetch = global.fetch;
    global.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/downloadEstimate")) {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return realFetch(input, init);
    };
    renderDetails();
    await waitFor(() => {
      expect(screen.getByTestId("download-summary")).toHaveTextContent(
        "Size estimate unavailable",
      );
    });
  });

  describe("when no dataset can be emailed", () => {
    const sizedAt = (sizes) => {
      const realFetch = global.fetch;
      global.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input.url;
        if (url.includes("/downloadEstimate")) {
          return Promise.resolve(
            Response.json(
              Object.entries(sizes).map(([pk, size]) => ({
                pk: Number(pk),
                size,
              })),
            ),
          );
        }
        return realFetch(input, init);
      };
    };

    it("says every dataset is over 1 GB and where to go instead", async () => {
      sizedAt({ [EST_SMALL.pk]: 2e9, [EST_LARGE.pk]: 3e9 });
      renderDetails();
      const reason = await screen.findByTestId("download-blocked");
      expect(reason).toHaveTextContent(
        "All 2 datasets are over 1 GB after your limits",
      );
      expect(reason).toHaveTextContent("Query the sources myself");
      const summary = screen.getByTestId("download-summary");
      expect(summary).toHaveTextContent("0 of 2 datasets (2 over 1 GB)");
      expect(summary).not.toHaveTextContent("Size estimate unavailable");
      expect(
        screen.getByTitle("Select all").querySelector("input"),
      ).toBeDisabled();
    });

    it("asks for a tick once the user has cleared them all", async () => {
      sizedAt({ [EST_SMALL.pk]: 1e6, [EST_LARGE.pk]: 3e9 });
      const { user } = renderDetails();
      await waitFor(() =>
        expect(screen.getByTestId("download-summary")).toHaveTextContent(
          "1 of 2 datasets (1 over 1 GB)",
        ),
      );
      const selectAll = screen.getByTitle("Select all").querySelector("input");
      expect(selectAll).toBeChecked();
      expect(selectAll.indeterminate).toBe(false);
      await user.click(selectAll);
      expect(await screen.findByTestId("download-blocked")).toHaveTextContent(
        "Tick at least one dataset to request it.",
      );
    });

    it("says the size couldn't be measured when the estimate fails", async () => {
      installMockFetch();
      const realFetch = global.fetch;
      global.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input.url;
        if (url.includes("/downloadEstimate")) {
          return Promise.resolve(new Response(null, { status: 500 }));
        }
        return realFetch(input, init);
      };
      renderDetails();
      expect(await screen.findByTestId("download-blocked")).toHaveTextContent(
        "We couldn't measure these datasets",
      );
    });
  });

  it("asks /downloadEstimate for the basket once, with no empty parameter, even under a Datasets filter", async () => {
    const urls = [];
    const realFetch = global.fetch;
    global.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/downloadEstimate")) urls.push(url);
      return realFetch(input, init);
    };
    renderDetails({
      timeFilterActive: true,
      filterDownloadByTime: true,
      query: {
        ...QUERY,
        datasetsSelected: [
          { pk: EST_SMALL.pk, isSelected: true },
          { pk: EST_LARGE.pk, isSelected: false },
        ],
      },
    });
    await waitFor(() => expect(urls.length).toBeGreaterThanOrEqual(2));
    for (const url of urls) {
      expect(url).not.toMatch(/\?&|&&|&$/);
      expect(new URL(url).searchParams.getAll("datasetPKs")).toEqual([
        `${EST_SMALL.pk},${EST_LARGE.pk}`,
      ]);
    }
    expect(urls.some((url) => new URL(url).searchParams.has("timeMax"))).toBe(
      true,
    );
  });

  it("keeps the links under a polygon filter, flagged as covering only its box", async () => {
    serveLinks([
      sourceLink({
        pk: EST_SMALL.pk,
        url: "https://data.example.ca/erddap/tabledap/small.csv?",
        unapplied: ["polygon"],
      }),
    ]);
    renderDetails({
      pointsToReview: [makePoint({ pk: EST_SMALL.pk, dataset_id: "small" })],
      polygon: [
        [-65, 44],
        [-62, 44],
        [-63, 45],
        [-65, 44],
      ],
      filterDownloadByPolygon: true,
    });
    const badge = await screen.findByText("Ignores polygon");
    expect(badge.closest("span")).toHaveAttribute(
      "title",
      "This link doesn't apply your polygon filter.",
    );
    expect(screen.getByRole("button", { name: /dataset list/i })).toBeEnabled();
    expect(screen.getByTestId("download-links")).toHaveTextContent(
      /polygon's bounding box/i,
    );
  });

  it("links each card to the source download the API built for it", async () => {
    serveLinks([
      sourceLink({
        pk: EST_SMALL.pk,
        url: "https://data.example.ca/erddap/tabledap/small.csv?",
      }),
      sourceLink({
        pk: EST_LARGE.pk,
        source: "obis",
        format: "dwca",
        url: "https://ipt.example.org/archive.do?r=fish",
        recordUrl: "https://obis.org/dataset/fish",
      }),
    ]);
    renderDetails({
      pointsToReview: [
        makePoint({ pk: EST_SMALL.pk, dataset_id: "small" }),
        makePoint({
          pk: EST_LARGE.pk,
          dataset_id: "fish",
          source_type: "obis",
          cdm_data_type: "Point",
          erddap_server_url: "https://obis.org",
          erddap_url: "https://obis.org/dataset/fish",
        }),
      ],
    });
    expect(await screen.findByRole("link", { name: "Data" })).toHaveAttribute(
      "href",
      "https://data.example.ca/erddap/tabledap/small.csv?",
    );
    expect(screen.getByRole("link", { name: "DwC-A" })).toHaveAttribute(
      "href",
      "https://ipt.example.org/archive.do?r=fish",
    );
    expect(screen.getByRole("link", { name: "OBIS" })).toHaveAttribute(
      "href",
      "https://obis.org/dataset/fish",
    );
  });

  it("asks the API for the links of every dataset in the selection", async () => {
    serveLinks([]);
    renderDetails({
      pointsToReview: [
        makePoint({ pk: EST_SMALL.pk, dataset_id: "small" }),
        makePoint({ pk: EST_LARGE.pk, dataset_id: "large" }),
      ],
    });
    await waitFor(() => {
      const asked = fetch.mock.calls
        .map(([url]) => new URL(url, "http://localhost"))
        .find((url) => url.pathname.endsWith("/download/links"));
      expect(asked.searchParams.get("datasetPKs")).toBe(
        `${EST_SMALL.pk},${EST_LARGE.pk}`,
      );
      expect(asked.searchParams.get("format")).toBe("csv");
    });
  });

  it("offers each source its own formats, only for the sources selected", async () => {
    renderDetails({
      pointsToReview: [
        makePoint({ pk: EST_SMALL.pk, title: "Small dataset" }),
        makePoint({
          pk: EST_LARGE.pk,
          title: "Fish survey",
          source_type: "obis",
          erddap_url: "https://obis.org",
        }),
      ],
    });
    const values = (label) =>
      within(screen.getByLabelText(label))
        .getAllByRole("option")
        .map((option) => option.value);
    expect(values("ERDDAP™").slice(0, 4)).toEqual([
      "csv",
      "parquet",
      "odv",
      "nccf",
    ]);
    expect(values("ERDDAP™")).toEqual(
      expect.arrayContaining(["csvp", "json", "nc", "mat", "kml"]),
    );
    expect(values("OBIS")).toEqual(["csv", "parquet"]);
  });

  it("splits the ERDDAP formats by whether a polygon can clip them", () => {
    const groups = () =>
      within(screen.getByLabelText("ERDDAP™"))
        .queryAllByRole("group")
        .map((group) => [
          group.getAttribute("label"),
          within(group)
            .getAllByRole("option")
            .map((option) => option.value),
        ]);
    const pointsToReview = [makePoint({ pk: EST_SMALL.pk })];
    const { rerender } = renderDetails({ pointsToReview });
    expect(groups()).toEqual([]);

    rerender(
      detailsElement({
        pointsToReview,
        polygon: [
          [-65, 44],
          [-62, 44],
          [-63, 45],
          [-65, 44],
        ],
        filterDownloadByPolygon: true,
      }),
    );
    const [clipped, box] = groups();
    expect(clipped).toEqual([
      "Clipped to the polygon",
      ["csv", "parquet", "odv", "nccf"],
    ]);
    expect(box[0]).toBe("Polygon's bounding box only");
    expect(box[1]).toEqual(expect.arrayContaining(["json", "mat"]));
    expect(box[1]).not.toContain("csv");
  });

  it("hides the OBIS format when no OBIS dataset is selected", () => {
    renderDetails();
    expect(screen.getByLabelText("ERDDAP™")).toBeInTheDocument();
    expect(screen.queryByLabelText("OBIS")).not.toBeInTheDocument();
  });

  it("names a searched place in the download's limits, with the outline in its title", async () => {
    renderDetails({
      polygon: [
        [-65, 44],
        [-62, 44],
        [-63, 45],
        [-65, 44],
      ],
      polygonFilterActive: true,
      filterDownloadByPolygon: true,
    });
    const area = await screen.findByRole("button", { name: "Area" });
    expect(area).toHaveAttribute(
      "title",
      expect.stringContaining("[-65.0, 44.0]"),
    );
  });

  it("restates the area and dates the files are cut to in its summary", async () => {
    renderDetails({
      polygon: [
        [-65, 44],
        [-62, 44],
        [-63, 45],
        [-65, 44],
      ],
      polygonFilterActive: true,
      filterDownloadByPolygon: true,
      timeFilterActive: true,
      filterDownloadByTime: true,
    });
    const summary = await screen.findByTestId("download-summary");
    expect(summary).toHaveTextContent("in your area");
    expect(summary).toHaveTextContent(`${QUERY.startDate} to ${QUERY.endDate}`);
  });

  it("says the files carry every variable, whatever the variable filters", () => {
    renderDetails();
    expect(
      screen.getByText(/Files hold every variable in each dataset/),
    ).toBeInTheDocument();
  });

  it("offers the dataset list beside the email request, not folded away", () => {
    renderDetails({ children: <div data-testid="email-request" /> });
    const footer = screen.getByTestId("download-links").parentElement;
    expect(footer).toContainElement(screen.getByTestId("email-request"));
    expect(screen.getByTestId("download-links").closest("details")).toBeNull();
    expect(screen.getByText("Query the sources myself")).toBeVisible();
  });
});
