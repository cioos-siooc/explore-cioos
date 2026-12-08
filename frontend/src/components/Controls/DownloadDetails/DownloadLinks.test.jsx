import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import * as React from "react";

import { renderWithProviders } from "../../../test/renderWithProviders.jsx";
import { installMockFetch } from "../../../test/mockFetch.js";
import DownloadLinks from "./DownloadLinks.jsx";
// As GET /download/links answers (web-api/utils/downloadLinks.js).
const erddapLink = {
  pk: 1,
  datasetId: "ios_ctd_profiles",
  title: "IOS CTD Profiles",
  source: "erddap",
  format: "csv",
  url: "https://data.cioospacific.ca/erddap/tabledap/ios_ctd_profiles.csv?&time%3E=2020-01-01T00%3A00%3A00Z",
  unapplied: [],
  recordUrl: null,
  ckanUrl: "https://catalogue.cioos.ca/dataset/ff21-4d1e",
};

const obisLink = {
  pk: 2,
  datasetId: "5422689c",
  title: "Some occurrences",
  source: "obis",
  format: "dwca",
  url: "https://ipt.example.org/archive.do?r=occurrences",
  unapplied: ["time", "depth"],
  recordUrl: "https://obis.org/dataset/5422689c",
  ckanUrl: null,
};

const CSV = '"dataset_id"\n"ios_ctd_profiles"\n"5422689c"\n';

let csvResponse;

// Replaces the setup file's global createObjectURL stub with one that keeps
// the Blob it was given.
let saved;

function open({ links = [erddapLink, obisLink] } = {}) {
  return renderWithProviders(
    <DownloadLinks count={links.length} links={links} />,
    { providers: "app" },
  );
}

const csvButton = () => screen.getByRole("button", { name: /dataset list/i });
const panel = () => screen.getByTestId("download-links");

describe("DownloadLinks", () => {
  beforeEach(() => {
    saved = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      saved.push(blob);
      return "blob:test";
    });
    csvResponse = () => new Response(CSV);
    installMockFetch();
    const fixtures = fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) =>
        String(input).includes("/download/links.csv")
          ? csvResponse()
          : fixtures(input, init),
      ),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("saves the API's CSV of the selected datasets' links and citations", async () => {
    const { user } = open();
    await user.click(csvButton());

    await waitFor(() => expect(saved).toHaveLength(1));
    const asked = fetch.mock.calls
      .map(([url]) => new URL(url, "http://localhost"))
      .find((url) => url.pathname.endsWith("/download/links.csv"));
    expect(asked.searchParams.get("datasetPKs")).toBe("1,2");
    expect(asked.searchParams.get("lang")).toMatch(/^(en|fr)$/);
    expect(await saved[0].text()).toBe(CSV);
  });

  it("saves nothing and says so when the CSV can't be fetched", async () => {
    csvResponse = () => new Response("", { status: 500 });
    const { user } = open();
    await user.click(csvButton());

    expect(await screen.findByText(/couldn't build/i)).toBeVisible();
    expect(saved).toEqual([]);
    expect(csvButton()).toBeEnabled();
  });

  it("is still offered under a polygon filter, flagged as only covering its box", () => {
    open({ links: [{ ...erddapLink, unapplied: ["polygon"] }] });
    expect(panel()).toHaveTextContent(/polygon's bounding box/i);
    expect(csvButton()).toBeEnabled();
  });

  it("says nothing of a polygon for a rectangle, which the links carry", () => {
    open({ links: [erddapLink] });
    expect(panel()).not.toHaveTextContent(/bounding box/i);
  });

  it("flags OBIS archives under an area-only filter", () => {
    open({ links: [{ ...obisLink, unapplied: ["bbox"] }] });
    expect(panel()).toHaveTextContent(/area filters aren.t applied/i);
  });

  it("says what the links could not carry", () => {
    open({ links: [{ ...erddapLink, unapplied: ["depth"] }, obisLink] });
    expect(panel()).toHaveTextContent(/no depth variable/i);
    expect(panel()).toHaveTextContent(/whole Darwin Core Archive/i);
  });

  it("says nothing of OBIS archives when no filter subsets the request", () => {
    open({ links: [{ ...obisLink, unapplied: [] }] });
    expect(panel()).not.toHaveTextContent(/filters aren.t applied/i);
  });

  it("stays quiet about filters that were carried in full", () => {
    open({ links: [erddapLink] });
    expect(panel()).not.toHaveTextContent(/depth variable/i);
    expect(panel()).not.toHaveTextContent(/filters aren.t applied/i);
  });

  it("has nothing to offer for an empty selection", () => {
    open({ links: [] });
    expect(panel()).toHaveTextContent("No datasets selected");
    expect(csvButton()).toBeDisabled();
  });
});
