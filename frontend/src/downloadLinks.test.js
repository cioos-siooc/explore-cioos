import { describe, it, expect } from "vitest";

import { localizedCkanUrl, localizedErddapUrl } from "./downloadLinks.js";

const erddapRow = {
  pk: 1,
  dataset_id: "ios_ctd_profiles",
  title: "IOS CTD Profiles",
  source_type: "erddap",
  erddap_server_url: "https://data.cioospacific.ca/erddap",
  cdm_data_type: "Profile",
  has_depth: true,
  ckan_url: "https://catalogue.cioos.ca/dataset/ff21-4d1e",
};

const obisRow = {
  pk: 2,
  dataset_id: "5422689c-d83d-44e8-87f4-a4b0a5117181",
  title: "Some occurrences",
  source_type: "obis",
  erddap_server_url: "https://obis.org",
  cdm_data_type: "Point",
  erddap_url: "https://obis.org/dataset/5422689c-d83d-44e8-87f4-a4b0a5117181",
  archive_url: "https://ipt.example.org/archive.do?r=occurrences",
};

describe("localizedCkanUrl", () => {
  it("prefixes the catalogue page with the French locale", () => {
    expect(localizedCkanUrl(erddapRow.ckan_url, "fr")).toBe(
      "https://catalogue.cioos.ca/fr/dataset/ff21-4d1e",
    );
  });

  it("names English too, since the catalogue's default is configurable", () => {
    expect(localizedCkanUrl(erddapRow.ckan_url, "en")).toBe(
      "https://catalogue.cioos.ca/en/dataset/ff21-4d1e",
    );
  });

  it("has nothing to localize for a dataset with no catalogue entry", () => {
    expect(localizedCkanUrl(null, "fr")).toBeNull();
  });
});

describe("localizedErddapUrl", () => {
  const landing = "https://data.cioospacific.ca/erddap/tabledap/ios.html";

  it("puts the language right after the server base", () => {
    expect(localizedErddapUrl(erddapRow, landing, "fr")).toBe(
      "https://data.cioospacific.ca/erddap/fr/tabledap/ios.html",
    );
  });

  it("works from the landing page alone", () => {
    expect(localizedErddapUrl({ erddap_url: landing }, landing, "fr")).toBe(
      "https://data.cioospacific.ca/erddap/fr/tabledap/ios.html",
    );
  });

  it("names English too, since the server's default is configurable", () => {
    expect(localizedErddapUrl(erddapRow, landing, "en")).toBe(
      "https://data.cioospacific.ca/erddap/en/tabledap/ios.html",
    );
  });

  it("leaves OBIS pages as they are", () => {
    const obisPage = `https://obis.org/dataset/${obisRow.dataset_id}`;
    expect(localizedErddapUrl(obisRow, obisPage, "fr")).toBe(obisPage);
  });
});
