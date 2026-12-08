const db = require("../db");

// The source's citation, else one built from its metadata: source_citation in
// downloader/cioos_downloader/package.py, so the list cites as the package does.
function compactCitation(row, lang) {
  const metadata = row.metadata || {};
  const localized = (field) => field?.[lang] || field?.en || field?.fr;
  const tidy = (text) => String(text).replace(/\s+/g, " ").trim();
  const own = localized(metadata.citation);
  if (own) return /[.!?]$/.test(tidy(own)) ? tidy(own) : `${tidy(own)}.`;

  const contacts = metadata.contacts || [];
  const cited = contacts.filter((c) => c.cited);
  const authors = (cited.length ? cited : contacts)
    .map((c) => c.name || c.organization)
    .filter(Boolean)
    .join("; ");
  const dates = metadata.dates || {};
  const date = dates.published || dates.created || dates.revised;
  const year = date ? String(date).slice(0, 4) : null;
  const head = authors ? authors + (year ? ` (${year})` : "") : year;
  const title = (lang === "fr" && row.title_fr) || row.title || row.dataset_id;
  return `${[head, title, metadata.doi || row.landing_url]
    .filter(Boolean)
    .map((part) => part.replace(/\.$/, ""))
    .join(". ")}.`;
}

async function datasetCitations(pks, lang = "en") {
  const { rows } = await db.raw(
    `SELECT pk_url AS pk, dataset_id, title, title_fr, metadata,
            CASE WHEN source_type = 'obis'
                 THEN 'https://obis.org/dataset/' || dataset_id
                 ELSE erddap_url || '/info/' || dataset_id || '/index.html'
            END AS landing_url
     FROM cde.datasets
     WHERE pk_url = ANY (:pks)`,
    { pks },
  );
  return rows.map((row) => {
    const license = row.metadata?.license || {};
    return {
      pk: row.pk,
      license: license.title?.replace(/\s+/g, " ").trim() || null,
      license_url: license.url || null,
      citation: compactCitation(row, lang),
    };
  });
}

module.exports = { datasetCitations };
