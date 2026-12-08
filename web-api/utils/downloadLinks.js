// Direct links to each dataset's source server, for people and agents who
// fetch the data themselves rather than queue a package. The ERDDAP query is
// deliberately variable-less, returning every variable: a user following a
// link to the source wants the source.

// The ERDDAP file type behind each package format (FORMATS in
// downloader/cioos_downloader/download_erddap.py). The downloader parses only
// the clippable ones, so only they can be cut to a polygon; the rest are
// packaged as ERDDAP writes them, over the polygon's bounding box.
const CLIPPABLE_ERDDAP_FORMATS = {
  csv: "csv",
  parquet: "parquetWMeta",
  odv: "odvTxt",
  nccf: "ncCF",
};
const RAW_FORMATS = [
  "csvp",
  "csv0",
  "tsv",
  "tsvp",
  "tsv0",
  "nccsv",
  "esriCsv",
  "json",
  "jsonlCSV1",
  "jsonlCSV",
  "jsonlKVP",
  "geoJson",
  "ncoJson",
  "dataTable",
  "nc",
  "ncCFMA",
  "mat",
  "itx",
  "asc",
  "dods",
  "htmlTable",
  "xhtml",
  "kml",
];
const ERDDAP_FORMATS = {
  ...CLIPPABLE_ERDDAP_FORMATS,
  ...Object.fromEntries(RAW_FORMATS.map((format) => [format, format])),
};

// A bare date is a whole day: the end of the last one, or data recorded on
// the closing date is dropped.
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value);
const timeFrom = (value) => (isDate(value) ? `${value}T00:00:00Z` : value);
const timeTo = (value) => (isDate(value) ? `${value}T23:59:59Z` : value);

// A bare `>` gets mangled by mail clients, chat and spreadsheets.
const constrain = (variable, operator, value) =>
  `${variable}${encodeURIComponent(operator)}=${encodeURIComponent(value)}`;

// Some rows only carry the landing page.
function erddapServerBase(row) {
  const base = row?.erddap_server_url;
  if (base) return base.replace(/\/$/, "");
  const landing = row?.erddap_url;
  if (!landing) return null;
  return landing.replace(/\/(tabledap|griddap)\/.*$/, "");
}

// The downloader's query_box: a polygon reaches ERDDAP as its bounding box,
// and longitudes clamp to ±180 (the map sends world copies out to ±360).
function queryBox({ latMin, latMax, lonMin, lonMax, polygon }) {
  let box;
  if (polygon) {
    const ring = JSON.parse(polygon);
    const lons = ring.map(([lon]) => lon);
    const lats = ring.map(([, lat]) => lat);
    box = [
      Math.min(...lons),
      Math.min(...lats),
      Math.max(...lons),
      Math.max(...lats),
    ];
  } else {
    box = [lonMin, latMin, lonMax, latMax].map((value) =>
      value === undefined || value === "" ? NaN : Number(value),
    );
    if (box.some(Number.isNaN)) return null;
  }
  const [west, south, east, north] = box;
  return [Math.max(west, -180), south, Math.min(east, 180), north];
}

// `constraints` takes the API's own time/depth/shape params. The leading `?&`
// is not a typo: ERDDAP 400s on `?time>=…` without it.
function erddapDownloadUrl(row, fileType, constraints = {}) {
  const server = erddapServerBase(row);
  if (!server || !row?.dataset_id) return null;

  const { timeMin, timeMax, depthMin, depthMax } = constraints;
  const parts = [];
  if (timeMin) parts.push(constrain("time", ">", timeFrom(timeMin)));
  if (timeMax) parts.push(constrain("time", "<", timeTo(timeMax)));
  const box = queryBox(constraints);
  if (box) {
    const [west, south, east, north] = box;
    parts.push(
      constrain("latitude", ">", south),
      constrain("latitude", "<", north),
      constrain("longitude", ">", west),
      constrain("longitude", "<", east),
    );
  }
  // tabledap 400s on a constraint for an undeclared variable.
  if (row.has_depth) {
    if (depthMin != null) parts.push(constrain("depth", ">", depthMin));
    if (depthMax != null) parts.push(constrain("depth", "<", depthMax));
  }
  return `${server}/tabledap/${row.dataset_id}.${fileType}?${parts
    .map((part) => `&${part}`)
    .join("")}`;
}

// Grids are skipped: griddap subsets by index ranges, so the map's filters
// can't be carried into one. `unapplied` names each download filter the link
// leaves out.
function buildDownloadLinks(rows, packageFormat, constraints = {}) {
  const { timeMin, timeMax, depthMin, depthMax, polygon } = constraints;
  const byTime = Boolean(timeMin || timeMax);
  const byBox = !polygon && Boolean(queryBox(constraints));
  const byDepth = depthMin != null || depthMax != null;
  return (rows || [])
    .filter((row) => row?.cdm_data_type !== "Grid")
    .map((row) => {
      const link = {
        pk: row.pk,
        datasetId: row.dataset_id,
        title: row.title,
        recordUrl: row.erddap_url || null,
        ckanUrl: row.ckan_url || null,
      };
      // A Darwin Core Archive is the whole dataset: no filter reaches it.
      if (row.source_type === "obis") {
        return {
          ...link,
          source: "obis",
          format: "dwca",
          url: row.archive_url || null,
          unapplied: [
            byTime && "time",
            byDepth && "depth",
            byBox && "bbox",
            polygon && "polygon",
          ].filter(Boolean),
        };
      }
      const format = ERDDAP_FORMATS[packageFormat];
      const url = format && erddapDownloadUrl(row, format, constraints);
      if (!url) return null;
      // A polygon can only reach ERDDAP as its bounding box.
      return {
        ...link,
        source: "erddap",
        format,
        url,
        unapplied: [
          byDepth && !row.has_depth && "depth",
          polygon && "polygon",
        ].filter(Boolean),
      };
    })
    .filter(Boolean);
}

const csvCell = (value) => `"${String(value).replace(/"/g, '""')}"`;

// `citations` is datasetCitations()' answer; a dataset it lacks still gets
// its row.
function linksToCsv(links, citations = []) {
  const byPk = new Map(citations.map((entry) => [entry.pk, entry]));
  const rows = [
    [
      "dataset_id",
      "title",
      "source",
      "format",
      "download_url",
      "filters_not_applied",
      "record_url",
      // The human page, not the API record: CSVs are read in spreadsheets.
      "catalogue_url",
      "license",
      "license_url",
      "citation",
    ],
    ...links.map((link) => {
      const cited = byPk.get(link.pk) || {};
      return [
        link.datasetId,
        link.title || "",
        link.source,
        link.format,
        link.url || "",
        link.unapplied.join(" "),
        link.recordUrl || "",
        link.ckanUrl || "",
        cited.license || "",
        cited.license_url || "",
        cited.citation || "",
      ];
    }),
  ];
  return `${rows.map((row) => row.map(csvCell).join(",")).join("\n")}\n`;
}

module.exports = {
  ERDDAP_FORMATS,
  buildDownloadLinks,
  erddapDownloadUrl,
  linksToCsv,
};
