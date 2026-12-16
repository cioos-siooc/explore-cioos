import * as React from "react";
import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { Routes, Route } from "react-router";

import { renderWithProviders } from "../../test/renderWithProviders.jsx";
import { installMockHarvestFetch } from "../../test/mockHarvestFetch.js";
import HarvestDataset from "./HarvestDataset.jsx";

const SLUG = "erddap-example-com-erddap";
const DATASET_ID = "obs_270";
const PATH = `/dataset/${SLUG}/${DATASET_ID}`;

const LATEST = {
  run_id: "r1",
  attempted_at: "2024-03-01T00:00:00Z",
  status: "error",
  reason_code: "HTTP_ERROR",
  error_message: "500 Internal Server Error",
  duration_ms: 500,
  source: "erddap",
  query_urls: "https://a/1\nhttps://a/2",
  warnings: null,
  git_sha: "abc0000",
};
const OLDER = {
  run_id: "r0",
  attempted_at: "2024-02-01T00:00:00Z",
  status: "success",
  reason_code: null,
  error_message: null,
  duration_ms: 300,
  source: "erddap",
  git_sha: null,
};

function renderDataset() {
  return renderWithProviders(
    <Routes>
      <Route
        path="/harvest/dataset/:slug/:datasetId"
        element={<HarvestDataset />}
      />
    </Routes>,
    { url: `/harvest${PATH}` },
  );
}

describe("HarvestDataset", () => {
  it("includes the failed attempt's diagnostics in an unaddressed manager draft", async () => {
    const warnings = [
      { code: "ERDDAP_TIMEOUT", message: "Check proxy & query duration" },
    ];
    installMockHarvestFetch({
      [PATH]: {
        history: [{ ...LATEST, warnings }],
        erddap_url: "https://erddap.example.com/erddap",
      },
    });
    renderDataset();
    const link = await screen.findByRole("link", {
      name: "Draft email to ERDDAP manager",
    });
    const draft = new URL(link.href);
    expect(draft.protocol).toBe("mailto:");
    expect(draft.pathname).toBe("");
    expect(draft.searchParams.get("body")).toContain(warnings[0].message);
    expect(draft.searchParams.get("body")).toContain(DATASET_ID);
    expect(screen.getByText("ERDDAP request timed out")).toBeInTheDocument();
  });

  it("shows the latest attempt's status, reason, and the attempt history table", async () => {
    installMockHarvestFetch({
      [PATH]: {
        history: [LATEST, OLDER],
        meta: {
          content_hash: "deadbeef1234567890",
          content_hash_reason: null,
          last_updated_at: "2024-01-01T00:00:00Z",
        },
        erddap_url: "https://erddap.example.com/erddap",
      },
    });
    renderDataset();
    // The host name appears twice (the sub-header link and the breadcrumb).
    expect(
      (await screen.findAllByText("erddap.example.com")).length,
    ).toBeGreaterThan(0);

    // Scoped to the card: the same attempt is also the history table's newest
    // row, so a page-wide getByText is ambiguous.
    const card = document.querySelector(".harvest-latest-card");
    expect(card).toHaveTextContent("error");
    expect(card).toHaveTextContent("HTTP error");
    expect(card).toHaveTextContent("500 Internal Server Error");
    expect(card).toHaveTextContent("file");

    // Both history rows render, including the older, unrelated success.
    const table = document.querySelector(".harvest-table");
    expect(table).toHaveTextContent("success");
  });

  it("shows a cde_ingest=false opt-out as an info notice, not an error", async () => {
    installMockHarvestFetch({
      [PATH]: {
        history: [
          {
            ...LATEST,
            status: "skipped",
            reason_code: "INGEST_FLAG_FALSE",
            error_message: "Excluded on purpose",
          },
        ],
        meta: null,
        erddap_url: "https://erddap.example.com/erddap",
      },
    });
    renderDataset();
    await waitFor(() =>
      expect(
        document.querySelector(".harvest-latest-card"),
      ).toBeInTheDocument(),
    );
    const card = document.querySelector(".harvest-latest-card");
    expect(card).toHaveTextContent("Excluded (cde_ingest=false)");
    expect(card.querySelector(".harvest-info-box")).toHaveTextContent(
      "Excluded on purpose",
    );
    expect(card.querySelector(".harvest-error-box")).toBeNull();
  });

  it("shows the request URLs, marking the last one failed when the attempt errored", async () => {
    installMockHarvestFetch({
      [PATH]: {
        history: [LATEST],
        meta: null,
        erddap_url: "https://erddap.example.com/erddap",
      },
    });
    const { user } = renderDataset();
    await waitFor(() =>
      expect(
        document.querySelector(".harvest-latest-card"),
      ).toBeInTheDocument(),
    );
    // The history row has its own "Request URLs" disclosure; scope to the card.
    const card = document.querySelector(".harvest-latest-card");
    const { getByText } = within(card);
    await user.click(getByText("Request URLs (2)"));
    const items = card.querySelectorAll(".harvest-query-urls li");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("✓");
    expect(items[1]).toHaveTextContent("✗");
  });

  it("shows the fetch-error state when the dataset has no harvest history", async () => {
    installMockHarvestFetch({ [PATH]: null });
    renderDataset();
    expect(await screen.findByText(/404/)).toBeInTheDocument();
  });

  it("shows a truncation notice when the API caps the attempt history", async () => {
    installMockHarvestFetch({
      [PATH]: {
        history: [LATEST, OLDER],
        historyTruncated: true,
        historyLimit: 200,
        meta: null,
        erddap_url: "https://erddap.example.com/erddap",
      },
    });
    renderDataset();
    expect(
      await screen.findByText("Showing the 2 most recent attempts."),
    ).toBeInTheDocument();
  });

  it("omits the truncation notice when the API returns the full history", async () => {
    installMockHarvestFetch({
      [PATH]: {
        history: [LATEST, OLDER],
        historyTruncated: false,
        meta: null,
        erddap_url: "https://erddap.example.com/erddap",
      },
    });
    renderDataset();
    await waitFor(() =>
      expect(
        document.querySelector(".harvest-latest-card"),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText(/most recent attempts/)).not.toBeInTheDocument();
  });

  it("links out to ERDDAP by default, and to OBIS for an OBIS-sourced dataset", async () => {
    installMockHarvestFetch({
      [PATH]: {
        history: [{ ...LATEST, source: "obis", status: "success" }],
        meta: null,
        erddap_url: "https://obis.org",
      },
    });
    renderDataset();
    const link = await screen.findByText("View on OBIS ↗");
    expect(link).toHaveAttribute(
      "href",
      `https://obis.org/dataset/${DATASET_ID}`,
    );
  });

  it("lists the latest successful harvest's warnings even when the latest attempt is an unchanged skip", async () => {
    installMockHarvestFetch({
      [PATH]: {
        history: [
          { ...OLDER, run_id: "r2", warnings: null },
          {
            ...OLDER,
            warnings: [
              { code: "FEATURES_DROPPED", message: "2 dropped" },
              { code: "DAY_COUNT_FALLBACK", message: "time span" },
            ],
          },
        ],
        meta: null,
        currentWarnings: [
          {
            code: "NON_CF_STANDARD_NAMES",
            message: "2 names are not CF",
            count: 2,
            items: ["foo_bar", "baz_qux"],
          },
        ],
        erddap_url: "https://erddap.example.com/erddap",
      },
    });
    const { user } = renderDataset();
    await waitFor(() =>
      expect(
        document.querySelector(".harvest-latest-card"),
      ).toBeInTheDocument(),
    );
    const box = document.querySelector(
      ".harvest-latest-card .harvest-warning-box",
    );
    expect(box).toHaveTextContent(
      "Non-CF standard names (2): 2 names are not CF",
    );
    await user.click(within(box).getByText("Affected items (2)"));
    expect(within(box).getByText("foo_bar")).toBeVisible();

    const table = document.querySelector(".harvest-table");
    const marker = within(table).getByText("⚠ 2");
    expect(marker.getAttribute("title")).toContain("2 dropped");
  });

  it("renders no warning box when the latest success had none", async () => {
    installMockHarvestFetch({
      [PATH]: {
        history: [OLDER],
        meta: null,
        currentWarnings: null,
        erddap_url: "https://erddap.example.com/erddap",
      },
    });
    renderDataset();
    await waitFor(() =>
      expect(
        document.querySelector(".harvest-latest-card"),
      ).toBeInTheDocument(),
    );
    expect(document.querySelector(".harvest-warning-box")).toBeNull();
  });
});
