// The package formats. The downloader parses only the clippable ones, so only
// they can be cut to a polygon; the rest are packaged as ERDDAP writes them,
// over the polygon's bounding box. The direct source links are built by the
// API (GET /download/links, web-api/utils/downloadLinks.js).
export const CLIPPABLE_FORMATS = ["csv", "parquet", "odv", "nccf"];
export const RAW_FORMATS = [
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
const CKAN_DATASET_PATH = "/dataset/";

// Both CKAN and ERDDAP (2.12+) default to whatever language their manager
// set, so the page's language is always named in the URL.
const urlLanguage = (language) => (language?.startsWith("fr") ? "fr" : "en");

export function localizedCkanUrl(ckanUrl, language) {
  if (!ckanUrl) return ckanUrl;
  const [origin, id] = ckanUrl.split(CKAN_DATASET_PATH);
  if (!id) return ckanUrl;
  return `${origin}/${urlLanguage(language)}${CKAN_DATASET_PATH}${id}`;
}

// ERDDAP takes the language as the first segment after the server base.
// obis.org has no French UI.
export function localizedErddapUrl(row, url, language) {
  if (!url || row?.source_type === "obis") return url;
  const base = erddapServerBase(row);
  if (!base || !url.startsWith(`${base}/`)) return url;
  return `${base}/${urlLanguage(language)}${url.slice(base.length)}`;
}

// Some rows (and the download panel's reshaping) only carry the landing page.
export function erddapServerBase(row) {
  const base = row?.erddap_server_url;
  if (base) return base.replace(/\/$/, "");
  const landing = row?.erddap_url;
  if (!landing) return null;
  return landing.replace(/\/(tabledap|griddap)\/.*$/, "");
}

export function saveUrl(url, filename = "") {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export function downloadTextFile(filename, text, mimeType = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  saveUrl(url, filename);
  URL.revokeObjectURL(url);
}
