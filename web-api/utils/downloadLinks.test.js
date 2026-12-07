const test = require("node:test");
const assert = require("node:assert/strict");

const {
  ERDDAP_FORMATS,
  buildDownloadLinks,
  erddapDownloadUrl,
  linksToCsv,
} = require("./downloadLinks");

const erddapRow = {
  pk: 1,
  dataset_id: "ios_ctd_profiles",
  title: "IOS CTD Profiles",
  source_type: null,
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

const allFilters = {
  timeMin: "2020-01-01",
  timeMax: "2020-12-31",
  depthMin: "0",
  depthMax: "100",
};

test("opens the constraint list with '&', which tabledap requires", () => {
  const url = erddapDownloadUrl(erddapRow, "csv", allFilters);
  assert.ok(url.includes("/tabledap/ios_ctd_profiles.csv?&time%3E="));
  // Not `?time>=…`, which ERDDAP answers with 400.
  assert.ok(!url.includes(".csv?time"));
});

test("carries the whole closing day, not just its first instant", () => {
  const url = decodeURIComponent(
    erddapDownloadUrl(erddapRow, "csv", allFilters),
  );
  assert.ok(url.includes("time<=2020-12-31T23:59:59Z"));
  assert.ok(url.includes("time>=2020-01-01T00:00:00Z"));
});

test("passes a full timestamp through as given", () => {
  const url = decodeURIComponent(
    erddapDownloadUrl(erddapRow, "csv", { timeMin: "2020-06-01T12:00:00Z" }),
  );
  assert.ok(url.includes("time>=2020-06-01T12:00:00Z"));
});

test("omits the depth constraint for a dataset with no depth variable", () => {
  // tabledap 400s on `depth>=` there ("Unrecognized constraint variable"),
  // so the link is better off unfiltered by depth than broken.
  const url = erddapDownloadUrl(
    { ...erddapRow, has_depth: false },
    "csv",
    allFilters,
  );
  assert.ok(!url.includes("depth"));
  assert.ok(url.includes("time%3E="));
});

test("emits a bare dataset URL when no filter applies", () => {
  assert.equal(
    erddapDownloadUrl(erddapRow, "parquetWMeta", {}),
    "https://data.cioospacific.ca/erddap/tabledap/ios_ctd_profiles.parquetWMeta?",
  );
});

test("falls back to the landing page's server when only that is known", () => {
  const url = erddapDownloadUrl(
    {
      dataset_id: "abc",
      erddap_url: "https://catalogue.hakai.org/erddap/tabledap/abc.html",
    },
    "csv",
    {},
  );
  assert.equal(url, "https://catalogue.hakai.org/erddap/tabledap/abc.csv?");
});

test("maps the clippable formats to their ERDDAP file type and passes the rest through", () => {
  assert.equal(ERDDAP_FORMATS.parquet, "parquetWMeta");
  assert.equal(ERDDAP_FORMATS.odv, "odvTxt");
  assert.equal(ERDDAP_FORMATS.nccf, "ncCF");
  assert.equal(ERDDAP_FORMATS.geoJson, "geoJson");
});

test("routes each row to its own source", () => {
  const links = buildDownloadLinks([erddapRow, obisRow], "csv", allFilters);
  assert.deepEqual(
    links.map((link) => link.source),
    ["erddap", "obis"],
  );
  assert.ok(links[0].url.includes("/tabledap/"));
  assert.equal(links[1].url, obisRow.archive_url);
});

test("asks ERDDAP for the package format's file type, OBIS for its DwC-A", () => {
  const [erddap, obis] = buildDownloadLinks(
    [erddapRow, obisRow],
    "parquet",
    allFilters,
  );
  assert.ok(erddap.url.includes("/tabledap/ios_ctd_profiles.parquetWMeta?"));
  assert.equal(obis.format, "dwca");
  assert.equal(obis.recordUrl, obisRow.erddap_url);
});

test("keeps an OBIS row with no harvested archive, linking only its record", () => {
  const [obis] = buildDownloadLinks(
    [{ ...obisRow, archive_url: null }],
    "csv",
    {},
  );
  assert.equal(obis.url, null);
  assert.equal(obis.recordUrl, obisRow.erddap_url);
});

const box = { latMin: "44", latMax: "45", lonMin: "-64", lonMax: "-63" };

test("flags every filter on an OBIS archive, which is the whole dataset", () => {
  const polygon = "[[-64,44],[-63,44],[-63,45],[-64,44]]";
  const [obis] = buildDownloadLinks([obisRow], "csv", {
    ...allFilters,
    polygon,
  });
  assert.deepEqual(obis.unapplied, ["time", "depth", "polygon"]);
  const [boxed] = buildDownloadLinks([obisRow], "csv", box);
  assert.deepEqual(boxed.unapplied, ["bbox"]);
  const [whole] = buildDownloadLinks([obisRow], "csv", {});
  assert.deepEqual(whole.unapplied, []);
});

test("clips an ERDDAP link to the bounding box", () => {
  const [erddap] = buildDownloadLinks([erddapRow], "csv", box);
  const url = decodeURIComponent(erddap.url);
  assert.ok(url.includes("&latitude>=44&latitude<=45"));
  assert.ok(url.includes("&longitude>=-64&longitude<=-63"));
  assert.deepEqual(erddap.unapplied, []);
});

test("clamps a world-copy box to the ±180 longitudes ERDDAP stores", () => {
  const url = decodeURIComponent(
    erddapDownloadUrl(erddapRow, "csv", {
      ...box,
      lonMin: "-200",
      lonMax: "190",
    }),
  );
  assert.ok(url.includes("&longitude>=-180&longitude<=180"));
});

test("clips an ERDDAP link to a polygon's bounding box, still flagging the polygon", () => {
  const [erddap] = buildDownloadLinks([erddapRow], "csv", {
    ...allFilters,
    polygon: "[[-65,44],[-62,44],[-63,45.5],[-65,44]]",
  });
  const url = decodeURIComponent(erddap.url);
  assert.ok(url.includes("&latitude>=44&latitude<=45.5"));
  assert.ok(url.includes("&longitude>=-65&longitude<=-62"));
  assert.deepEqual(erddap.unapplied, ["polygon"]);
});

test("skips grids, which have no constraint-based subsetting", () => {
  assert.deepEqual(
    buildDownloadLinks(
      [{ ...erddapRow, cdm_data_type: "Grid" }],
      "csv",
      allFilters,
    ),
    [],
  );
});

test("flags a depth filter the link could not carry", () => {
  const [depthless] = buildDownloadLinks(
    [{ ...erddapRow, has_depth: false }],
    "csv",
    allFilters,
  );
  assert.deepEqual(depthless.unapplied, ["depth"]);
});

test("lists each dataset's query, catalogue page, licence and citation", () => {
  const links = buildDownloadLinks([erddapRow, obisRow], "csv", allFilters);
  const csv = linksToCsv(links, [
    {
      pk: 1,
      license: "CC-BY 4.0",
      license_url: "https://cc.org/by/4.0",
      citation: "IOS (2020). CTD.",
    },
  ]);
  const [header, erddap, obis] = csv.trim().split("\n");
  assert.equal(
    header,
    '"dataset_id","title","source","format","download_url","filters_not_applied","record_url","catalogue_url","license","license_url","citation"',
  );
  assert.equal(
    erddap,
    `"ios_ctd_profiles","IOS CTD Profiles","erddap","csv","${links[0].url}","","","https://catalogue.cioos.ca/dataset/ff21-4d1e","CC-BY 4.0","https://cc.org/by/4.0","IOS (2020). CTD."`,
  );
  // No catalogue entry and no citation answer: empty cells, not a dropped row.
  assert.ok(obis.endsWith(',"","","",""'));
});

test("keeps a cell whole across commas and quotes", () => {
  const csv = linksToCsv(
    buildDownloadLinks(
      [{ ...erddapRow, title: 'Profiles, "inshore"' }],
      "csv",
      allFilters,
    ),
  );
  assert.ok(csv.trim().split("\n")[1].includes('"Profiles, ""inshore"""'));
});
