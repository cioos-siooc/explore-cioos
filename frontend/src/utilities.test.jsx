import { describe, it, expect, vi } from "vitest";

import {
  formatDepthRange,
  abbreviateString,
  applyDatasetPKs,
  areaFromBounds,
  capitalizeFirstLetter,
  coverPadding,
  createDataFilterQueryString,
  createSelectionQueryString,
  datasetMatchesUrlKey,
  escapeHtml,
  filterOptionLabel,
  formatDatasetCount,
  formatErddapServerName,
  formatSize,
  formatSizeEstimate,
  generateColorStops,
  getCurrentRangeLevel,
  parseArea,
  toggleOptionExcluded,
  toggleOptionIncluded,
  polygonIsRectangle,
  sumSizeEstimates,
  polygonToWkt,
  quantizeCountRange,
  viewportCountRange,
  rangesEqual,
  rangeLevelHasData,
  revealOffset,
  selectionFromSearchParams,
  splitAtAntimeridian,
  splitTrackRuns,
  validateEmail,
} from "./utilities.jsx";
import { colorScale, defaultQuery } from "./components/config.js";
import erddapServers from "./erddapServers.json";

// defaultQuery lacks the *Selected arrays FilterProvider always supplies.
function makeQuery(overrides = {}) {
  return {
    ...defaultQuery,
    orgsSelected: [],
    eovsSelected: [],
    platformsSelected: [],
    datasetsSelected: [],
    scientificNamesSelected: [],
    obisNodesSelected: [],
    erddapServersSelected: [],
    ...overrides,
  };
}

const selected = (title, extra = {}) => ({ title, isSelected: true, ...extra });
const excluded = (title, extra = {}) => ({
  title,
  isSelected: false,
  isExcluded: true,
  ...extra,
});
const unselected = (title, extra = {}) => ({
  title,
  isSelected: false,
  ...extra,
});

describe("createDataFilterQueryString", () => {
  it("emits nothing for an untouched query", () => {
    expect(createDataFilterQueryString(makeQuery())).toBe("");
  });

  it("emits only the fields that differ from their defaults", () => {
    const params = new URLSearchParams(
      createDataFilterQueryString(
        makeQuery({ startDate: "2020-01-01", endDepth: 500 }),
      ),
    );
    expect(params.get("timeMin")).toBe("2020-01-01");
    expect(params.get("depthMax")).toBe("500");
    // endDate and startDepth are untouched, so they stay out of the link.
    expect(params.has("timeMax")).toBe(false);
    expect(params.has("depthMin")).toBe(false);
  });

  it("lists selected eovs by title", () => {
    const query = makeQuery({
      eovsSelected: [
        selected("oxygen"),
        unselected("salinity"),
        selected("temperature"),
      ],
    });
    expect(
      new URLSearchParams(createDataFilterQueryString(query)).get("eovs"),
    ).toBe("oxygen,temperature");
  });

  it("omits a dimension whose options are all selected", () => {
    // "everything" and "no filter" are the same request, and the shorter link
    // is the one worth sharing.
    const query = makeQuery({
      platformsSelected: [selected("glider"), selected("mooring")],
      orgsSelected: [selected("DFO", { pk: 1 }), selected("MEDS", { pk: 2 })],
    });
    const params = new URLSearchParams(createDataFilterQueryString(query));
    expect(params.has("platforms")).toBe(false);
    expect(params.has("organizations")).toBe(false);
  });

  it("sends organizations and datasets as pks, not titles", () => {
    const query = makeQuery({
      orgsSelected: [selected("DFO", { pk: 7 }), unselected("MEDS", { pk: 8 })],
      datasetsSelected: [
        selected("a", { pk: 11 }),
        unselected("b", { pk: 12 }),
      ],
    });
    const params = new URLSearchParams(createDataFilterQueryString(query));
    expect(params.get("organizations")).toBe("7");
    expect(params.get("datasetPKs")).toBe("11");
  });

  describe("the combined data-source filter", () => {
    const servers = (...flags) =>
      flags.map((on, i) =>
        on
          ? selected(`s${i}`, { url: `https://erddap${i}.example` })
          : unselected(`s${i}`, { url: `https://erddap${i}.example` }),
      );

    it("does not filter when every server and node is selected", () => {
      const params = new URLSearchParams(
        createDataFilterQueryString(
          makeQuery({
            erddapServersSelected: servers(true, true),
            obisNodesSelected: [selected("OBIS Canada")],
          }),
        ),
      );
      expect(params.has("erddapServers")).toBe(false);
      expect(params.has("obisNodes")).toBe(false);
      expect(params.has("includeObis")).toBe(false);
    });

    it("hides OBIS when only servers are picked", () => {
      const params = new URLSearchParams(
        createDataFilterQueryString(
          makeQuery({
            erddapServersSelected: servers(true, false),
            obisNodesSelected: [unselected("OBIS Canada")],
          }),
        ),
      );
      expect(params.get("includeObis")).toBe("false");
      expect(params.get("erddapServers")).toBe("https://erddap0.example");
    });

    it("names the nodes when any node is picked, so OBIS rows survive", () => {
      const params = new URLSearchParams(
        createDataFilterQueryString(
          makeQuery({
            erddapServersSelected: servers(true, false),
            obisNodesSelected: [
              selected("OBIS Canada"),
              unselected("OBIS USA"),
            ],
          }),
        ),
      );
      expect(params.get("obisNodes")).toBe("OBIS Canada");
      expect(params.get("erddapServers")).toBe("https://erddap0.example");
      expect(params.has("includeObis")).toBe(false);
    });

    it("sends excluded sources on their own, without hiding OBIS", () => {
      // An exclusion narrows; it must not trip the servers-only rule above,
      // which would drop every OBIS row the user did not exclude.
      const params = new URLSearchParams(
        createDataFilterQueryString(
          makeQuery({
            erddapServersSelected: [
              excluded("s0", { url: "https://erddap0.example" }),
              unselected("s1", { url: "https://erddap1.example" }),
            ],
            obisNodesSelected: [
              excluded("OBIS USA"),
              unselected("OBIS Canada"),
            ],
          }),
        ),
      );
      expect(params.get("excludeErddapServers")).toBe(
        "https://erddap0.example",
      );
      expect(params.get("excludeObisNodes")).toBe("OBIS USA");
      expect(params.has("erddapServers")).toBe(false);
      expect(params.has("obisNodes")).toBe(false);
      expect(params.has("includeObis")).toBe(false);
    });

    it("a portal's OBIS records keep OBIS in view, alone or beside its servers", () => {
      const alone = new URLSearchParams(
        createDataFilterQueryString(
          makeQuery({
            erddapServersSelected: servers(false),
            obisCataloguesSelected: [selected("SLGO")],
          }),
        ),
      );
      expect(alone.get("obisCatalogues")).toBe("SLGO");
      expect(alone.has("includeObis")).toBe(false);

      const withServer = new URLSearchParams(
        createDataFilterQueryString(
          makeQuery({
            erddapServersSelected: servers(true, false),
            obisCataloguesSelected: [
              selected("SLGO"),
              excluded("CIOOS Pacific"),
            ],
          }),
        ),
      );
      expect(withServer.get("erddapServers")).toBe("https://erddap0.example");
      expect(withServer.get("obisCatalogues")).toBe("SLGO");
      expect(withServer.get("excludeObisCatalogues")).toBe("CIOOS Pacific");
      expect(withServer.has("includeObis")).toBe(false);
    });
  });

  it("sends included and excluded options of one filter side by side", () => {
    const params = new URLSearchParams(
      createDataFilterQueryString(
        makeQuery({
          platformsSelected: [selected("glider"), excluded("mooring")],
          orgsSelected: [excluded("Org", { pk: 7 })],
          datasetsSelected: [
            excluded("Set", { pk: 11 }),
            unselected("B", { pk: 12 }),
          ],
        }),
      ),
    );
    expect(params.get("platforms")).toBe("glider");
    expect(params.get("excludePlatforms")).toBe("mooring");
    expect(params.get("excludeOrganizations")).toBe("7");
    expect(params.get("excludeDatasetPKs")).toBe("11");
    expect(params.has("organizations")).toBe(false);
    expect(params.has("datasetPKs")).toBe(false);
  });

  it("asks for all EOVs only when there is more than one to match", () => {
    // With one EOV "all" and "any" are the same selection; sending the flag
    // anyway would give it a second URL and cache key.
    const eovs = (...titles) => titles.map((title) => selected(title));
    const paramsFor = (eovsSelected, eovsMatchAll) =>
      new URLSearchParams(
        createDataFilterQueryString(makeQuery({ eovsSelected, eovsMatchAll })),
      );
    expect(paramsFor(eovs("oxygen", "salinity"), true).get("eovsMatch")).toBe(
      "all",
    );
    expect(paramsFor(eovs("oxygen"), true).has("eovsMatch")).toBe(false);
    expect(paramsFor(eovs("oxygen", "salinity"), false).has("eovsMatch")).toBe(
      false,
    );
  });

  it("every multi-valued list sends its match mode and its exclusions", () => {
    const params = new URLSearchParams(
      createDataFilterQueryString(
        makeQuery({
          eovsSelected: [excluded("salinity")],
          orgsSelected: [
            selected("A", { pk: 1 }),
            selected("B", { pk: 2 }),
            unselected("C", { pk: 3 }),
          ],
          orgsMatchAll: true,
          scientificNamesSelected: ["Gadus morhua", "Clupea harengus"],
          scientificNamesExcluded: ["Orcinus orca"],
          scientificNamesMatchAll: true,
        }),
      ),
    );
    expect(params.get("excludeEovs")).toBe("salinity");
    expect(params.get("organizations")).toBe("1,2");
    expect(params.get("organizationsMatch")).toBe("all");
    expect(params.get("scientificNamesMatch")).toBe("all");
    expect(params.get("excludeScientificNames")).toBe("Orcinus orca");
  });

  it("every org ticked is still a filter when all of them must match", () => {
    const orgsSelected = [selected("A", { pk: 1 }), selected("B", { pk: 2 })];
    const paramsFor = (orgsMatchAll) =>
      new URLSearchParams(
        createDataFilterQueryString(makeQuery({ orgsSelected, orgsMatchAll })),
      );
    expect(paramsFor(false).has("organizations")).toBe(false);
    expect(paramsFor(true).get("organizations")).toBe("1,2");
  });
});

describe("toggleOptionIncluded / toggleOptionExcluded", () => {
  const neutral = { pk: 1, isSelected: false, isExcluded: false };

  it("each toggles its own state on and off", () => {
    const included = toggleOptionIncluded(neutral);
    expect(included).toMatchObject({ isSelected: true, isExcluded: false });
    expect(toggleOptionIncluded(included)).toMatchObject(neutral);
    const excluded = toggleOptionExcluded(neutral);
    expect(excluded).toMatchObject({ isSelected: false, isExcluded: true });
    expect(toggleOptionExcluded(excluded)).toMatchObject(neutral);
  });

  it("switching to one clears the other", () => {
    expect(toggleOptionExcluded(toggleOptionIncluded(neutral))).toMatchObject({
      isSelected: false,
      isExcluded: true,
    });
    expect(toggleOptionIncluded(toggleOptionExcluded(neutral))).toMatchObject({
      isSelected: true,
      isExcluded: false,
    });
  });
});

describe("the drawn selection round-trips through the url", () => {
  // Closed rings, the way turf's bboxPolygon and mapbox-gl-draw produce them.
  const rectangle = [
    [-130, 48],
    [-120, 48],
    [-120, 55],
    [-130, 55],
    [-130, 48],
  ];
  const freeform = [
    [-130, 48],
    [-120, 50],
    [-125, 55],
    [-135, 52],
    [-130, 48],
  ];

  it("recognises a rectangle by its two distinct lats and lons", () => {
    expect(polygonIsRectangle(rectangle)).toBe(true);
    expect(polygonIsRectangle(freeform)).toBe(false);
  });

  it("serialises a rectangle as bounds and reads it back", () => {
    const queryString = createSelectionQueryString(rectangle);
    const params = new URLSearchParams(queryString);
    expect(params.get("latMin")).toBe("48.0000");
    expect(params.get("lonMax")).toBe("-120.0000");
    expect(params.has("polygon")).toBe(false);

    const restored = selectionFromSearchParams(params);
    expect(polygonIsRectangle(restored)).toBe(true);
    // Same corners, though not necessarily the same winding as the original.
    expect(new Set(restored.map(String))).toEqual(
      new Set(rectangle.map(String)),
    );
  });

  it("serialises a free-form ring verbatim and reads it back", () => {
    const params = new URLSearchParams(createSelectionQueryString(freeform));
    expect(selectionFromSearchParams(params)).toEqual(freeform);
  });

  it("returns undefined when the link holds no selection", () => {
    expect(
      selectionFromSearchParams(new URLSearchParams("zoom=3")),
    ).toBeUndefined();
  });

  it("ignores a partial bounding box rather than inventing corners", () => {
    expect(
      selectionFromSearchParams(new URLSearchParams("latMin=48&lonMin=-130")),
    ).toBeUndefined();
  });

  it("writes wkt from the ring as-is, without re-closing it", () => {
    expect(polygonToWkt(rectangle)).toBe(
      "POLYGON((-130 48, -120 48, -120 55, -130 55, -130 48))",
    );
  });

  it("reads its own wkt back", () => {
    expect(parseArea(polygonToWkt(freeform))).toEqual(freeform);
  });
});

describe("parseArea", () => {
  it("reads four numbers as west, south, east, north", () => {
    const box = parseArea("-130, 48, -120, 55");
    expect(polygonIsRectangle(box)).toBe(true);
    expect(parseArea("-130 48 -120 55")).toEqual(box);
    expect(box[0]).toEqual([-130, 48]);
  });

  it("closes an open wkt ring and keeps only the outer one", () => {
    expect(
      parseArea(
        "polygon (( -130 48, -120 50, -125 55 ), (-128 50, -126 50, -127 51))",
      ),
    ).toEqual([
      [-130, 48],
      [-120, 50],
      [-125, 55],
      [-130, 48],
    ]);
  });

  it.each([
    ["a search", "oxygen"],
    ["too few numbers", "-130, 48, -120"],
    ["west past east", "-120, 48, -130, 55"],
    ["off the globe", "-190, 48, -120, 55"],
    ["a line", "POLYGON((-130 48, -120 50, -130 48))"],
    ["a non-number", "POLYGON((-130 48, x 50, -125 55, -130 48))"],
    ["a latitude past the pole", "POLYGON((-130 48, -120 95, -125 55))"],
  ])("rejects %s", (_, text) => {
    expect(parseArea(text)).toBeUndefined();
  });

  it("rejects bounds that are blank", () => {
    expect(
      areaFromBounds({ west: NaN, south: 48, east: -120, north: 55 }),
    ).toBeUndefined();
  });
});

describe("applyDatasetPKs", () => {
  it("leaves the query alone while nothing narrows the datasets", () => {
    expect(applyDatasetPKs("eovs=oxygen", undefined)).toBe("eovs=oxygen");
  });

  it("narrows the query to the listed datasets", () => {
    const params = new URLSearchParams(applyDatasetPKs("eovs=oxygen", [3, 9]));
    expect(params.get("datasetPKs")).toBe("3,9");
    expect(params.get("eovs")).toBe("oxygen");
  });

  it("names the dropped datasets when that is the shorter list", () => {
    // ~5 bytes a pk: a narrowing that keeps nearly everything is a URL the
    // server answers with 431 unless it travels as what it dropped.
    const all = Array.from({ length: 10 }, (_, i) => i + 1);
    const params = new URLSearchParams(
      applyDatasetPKs("eovs=oxygen", all.slice(1), all),
    );
    expect(params.get("excludeDatasetPKs")).toBe("1");
    expect(params.get("datasetPKs")).toBeNull();
    expect(params.get("eovs")).toBe("oxygen");
  });

  it("still names what it kept when the narrowing drops more than it keeps", () => {
    const all = [1, 2, 3, 4, 5];
    const params = new URLSearchParams(applyDatasetPKs("", [1, 2], all));
    expect(params.get("datasetPKs")).toBe("1,2");
    expect(params.get("excludeDatasetPKs")).toBeNull();
  });

  it("sends neither list when the narrowing drops nothing", () => {
    const all = [1, 2, 3];
    expect(applyDatasetPKs("eovs=oxygen", [1, 2, 3], all)).toBe("eovs=oxygen");
  });

  it("keeps the datasets the filters already exclude", () => {
    // The Datasets filter can exclude on its own; the list's narrowing must add
    // to that exclusion, not overwrite it.
    const all = Array.from({ length: 10 }, (_, i) => i + 1);
    const params = new URLSearchParams(
      applyDatasetPKs("excludeDatasetPKs=42", all.slice(1), all),
    );
    expect(params.get("excludeDatasetPKs")).toBe("42,1");
  });

  it("asks for nothing at all when the list is empty", () => {
    // An empty datasetPKs would read as "no dataset filter" and answer for
    // the whole world.
    expect(new URLSearchParams(applyDatasetPKs("", [])).get("datasetPKs")).toBe(
      "0",
    );
  });
});

describe("string and count helpers", () => {
  it("abbreviates only past the limit", () => {
    expect(abbreviateString("short", 20)).toBe("short");
    expect(abbreviateString("a very long dataset title", 6)).toBe("a very...");
    expect(abbreviateString(undefined, 6)).toBeUndefined();
  });

  it("capitalises the first letter only", () => {
    expect(capitalizeFirstLetter("oxygen concentration")).toBe(
      "Oxygen concentration",
    );
  });

  it("labels catalogue options from their translations, without t()", () => {
    const t = vi.fn((key) => `t:${key}`);
    const dataset = {
      title: "ctd casts",
      titleTranslated: { en: "ctd casts", fr: null },
    };
    expect(filterOptionLabel(dataset, true, t, "fr")).toBe("Ctd casts");
    expect(
      filterOptionLabel(
        { ...dataset, titleTranslated: { en: "ctd casts", fr: "profils" } },
        true,
        t,
        "fr",
      ),
    ).toBe("Profils");
    expect(t).not.toHaveBeenCalled();
  });

  it("labels vocabulary options through t(), and untranslatable ones as-is", () => {
    const t = vi.fn(() => "oxygen");
    expect(filterOptionLabel({ title: "oxygenKey" }, true, t, "en")).toBe(
      "Oxygen",
    );
    expect(filterOptionLabel({ title: "dfo" }, false, t, "en")).toBe("Dfo");
    expect(t).toHaveBeenCalledTimes(1);
  });

  it("neutralises markup in harvested text", () => {
    expect(escapeHtml('<img src=x onerror="alert(1)">')).toBe(
      "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;",
    );
    expect(escapeHtml(null)).toBe("");
  });

  it("validates emails", () => {
    expect(validateEmail("someone@dfo-mpo.gc.ca")).toBe(true);
    expect(validateEmail("someone@localhost")).toBe(false);
    expect(validateEmail("not an email")).toBe(false);
  });

  it("shows the filtered count against the total only when they differ", () => {
    expect(formatDatasetCount(12, 12)).toBe("12");
    expect(formatDatasetCount(3, 12)).toBe("3 / 12");
    // Before the total is known there is only one number to show.
    expect(formatDatasetCount(3, undefined)).toBe("3");
    expect(formatDatasetCount(1234, 5678, "en")).toBe("1,234 / 5,678");
  });
});

describe("datasetMatchesUrlKey", () => {
  const row = {
    dataset_id: "ds1",
    erddap_url: "https://erddap.cioosatlantic.ca/erddap",
  };
  const params = (server) => new URLSearchParams({ dataset: "ds1", server });

  it("matches a link shared under a moved server's former URL", () => {
    expect(datasetMatchesUrlKey(row, params("cioosatlantic-ca-erddap"))).toBe(
      true,
    );
    expect(
      datasetMatchesUrlKey(row, params("erddap-cioosatlantic-ca-erddap")),
    ).toBe(true);
    expect(datasetMatchesUrlKey(row, params("other-erddap"))).toBe(false);
  });
});

describe("formatErddapServerName", () => {
  // The lookup is an exact match, so this pins the key form the harvester
  // stores: https, with the config's trailing slash stripped.
  it("names the MEDS server under the key the harvester stores, in both languages", () => {
    const url = "https://cnodc-cndoc.azure.cloud-nuage.dfo-mpo.gc.ca/erddap";
    expect(formatErddapServerName(url, "en", erddapServers)).toBe("DFO MEDS");
    expect(formatErddapServerName(url, "fr", erddapServers)).toBe("MPO SDMM");
  });

  it("falls back to the hostname for a server it has no label for", () => {
    expect(
      formatErddapServerName(
        "https://erddap.example.org/erddap",
        "en",
        erddapServers,
      ),
    ).toBe("erddap.example.org");
    expect(formatErddapServerName(null, "en", erddapServers)).toBe("");
  });
});

describe("legend range helpers", () => {
  // /legend answers with one range per zoom tier, keyed rather than ordered.
  const rangeLevels = {
    zoom0: [1, 100],
    zoom1: [1, 500],
    zoom2: [1, 900],
  };

  it("picks the tier covering the current zoom", () => {
    expect(getCurrentRangeLevel(rangeLevels, 3)).toBe(rangeLevels.zoom0);
    expect(getCurrentRangeLevel(rangeLevels, 3.9)).toBe(rangeLevels.zoom0);
    expect(getCurrentRangeLevel(rangeLevels, 4)).toBe(rangeLevels.zoom1);
    expect(getCurrentRangeLevel(rangeLevels, 6)).toBe(rangeLevels.zoom1);
    expect(getCurrentRangeLevel(rangeLevels, 9)).toBe(rangeLevels.zoom2);
  });

  it("falls back to the widest tier before the map reports a camera", () => {
    // Returning undefined here would read to a caller as "no data", which is a
    // different thing from "zoom not known yet".
    expect(getCurrentRangeLevel(rangeLevels, undefined)).toBe(
      rangeLevels.zoom0,
    );
  });

  it("treats a null-ended range as having no data", () => {
    // The API answers a query matching nothing with [null, null].
    expect(rangeLevelHasData([null, null])).toBe(false);
    expect(rangeLevelHasData([1, 10])).toBe(true);
    expect(rangeLevelHasData(undefined)).toBe(false);
  });

  it("compares ranges by value", () => {
    expect(rangesEqual([1, 10], [1, 10])).toBe(true);
    expect(rangesEqual([1, 10], [1, 11])).toBe(false);
    expect(rangesEqual(undefined, undefined)).toBe(true);
  });

  it("snaps a measured range onto rungs so a pan does not restyle the map", () => {
    // Two viewport maxima a drag apart land on the same rung, which is what
    // stops the ramp repainting and the legend renumbering for nothing.
    expect(quantizeCountRange([1, 1100])).toEqual(
      quantizeCountRange([1, 1200]),
    );
    // Both ends snap, each away from the middle of the domain.
    expect(quantizeCountRange([4, 1100])).toEqual([3, 1500]);
  });

  it("only ever widens, never clips a hex out of its own ramp", () => {
    const [lo, hi] = quantizeCountRange([37, 1100]);
    expect(lo).toBeLessThanOrEqual(37);
    expect(hi).toBeGreaterThanOrEqual(1100);
  });

  it("lands a clean decade on itself rather than the rung above", () => {
    // The log10/pow round trip puts 100 on 99.99999999999999 often enough that
    // without slack this would snap up to 150.
    expect(quantizeCountRange([1, 100])[1]).toBe(100);
  });

  it("rejects a range that describes no data", () => {
    expect(quantizeCountRange([null, null])).toBeUndefined();
    expect(quantizeCountRange(undefined)).toBeUndefined();
  });
});

describe("track geometry", () => {
  it("splits a track that crosses the antimeridian", () => {
    // A single MapLibre LineString drawn across ±180 wraps the wrong way round
    // the globe, so the run has to be cut where it crosses.
    const runs = splitAtAntimeridian([
      [170, 50],
      [179, 51],
      [-179, 52],
      [-170, 53],
    ]);
    expect(runs.length).toBeGreaterThan(1);
    expect(runs.flat().length).toBeGreaterThanOrEqual(4);
  });

  it("leaves a track that never crosses as one run", () => {
    const coords = [
      [-130, 48],
      [-128, 49],
      [-126, 50],
    ];
    expect(splitAtAntimeridian(coords)).toEqual([coords]);
  });

  it("breaks a track into runs at time gaps", () => {
    const coords = [
      [-130, 48],
      [-129, 48],
      [-100, 60],
      [-99, 60],
    ];
    const day = 24 * 60 * 60 * 1000;
    const t0 = Date.parse("2020-01-01T00:00:00Z");
    // Two clusters an implausible interval apart: one platform, two deployments.
    const times = [t0, t0 + 3600e3, t0 + 400 * day, t0 + 400 * day + 3600e3];
    const runs = splitTrackRuns(coords, times);
    expect(runs.length).toBeGreaterThan(1);
  });
});

describe("revealing a feature from under the panels", () => {
  const canvas = { left: 0, top: 0, right: 1366, bottom: 768 };

  it("gives the left column the left edge", () => {
    const sidebar = { left: 12, top: 12, right: 432, bottom: 756 };
    expect(coverPadding(canvas, [sidebar])).toEqual({
      top: 0,
      right: 0,
      bottom: 0,
      left: 432,
    });
  });

  it("gives a phone's bottom sheet the bottom edge", () => {
    const phone = { left: 0, top: 0, right: 390, bottom: 844 };
    const sheet = { left: 0, top: 422, right: 390, bottom: 844 };
    expect(coverPadding(phone, [sheet])).toEqual({
      top: 0,
      right: 0,
      bottom: 422,
      left: 0,
    });
  });

  it("keeps the widest inset when two panels share an edge", () => {
    const card = { left: 12, top: 400, right: 432, bottom: 756 };
    const miniCard = { left: 12, top: 80, right: 300, bottom: 200 };
    expect(coverPadding(canvas, [card, miniCard]).left).toBe(432);
  });

  it("ignores a panel parked off the canvas", () => {
    const parked = { left: -450, top: 12, right: -30, bottom: 756 };
    expect(coverPadding(canvas, [parked])).toEqual({
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    });
  });

  const free = { left: 432, top: 0, right: 1366, bottom: 768 };

  it("does not pan a box already clear of the panel", () => {
    const box = { left: 600, top: 300, right: 620, bottom: 320 };
    expect(revealOffset(box, free, 24)).toEqual([0, 0]);
  });

  it("pans just far enough to clear the panel", () => {
    const box = { left: 200, top: 750, right: 220, bottom: 770 };
    // panBy moves the camera, so the content travels the opposite way.
    expect(revealOffset(box, free, 24)).toEqual([-256, 26]);
  });

  it("gives up on a box too big to fit beside the panel", () => {
    const box = { left: 100, top: 100, right: 1300, bottom: 300 };
    expect(revealOffset(box, free, 24)).toBeNull();
  });
});

describe("createDataFilterQueryString — realtime", () => {
  const base = {
    ...defaultQuery,
    eovsSelected: [],
    orgsSelected: [],
    datasetsSelected: [],
    platformsSelected: [],
  };

  it("emits realtimeOnly only when the toggle is on", () => {
    expect(
      createDataFilterQueryString({ ...base, realtimeOnly: true }),
    ).toMatch(/(^|&)realtimeOnly=true(&|$)/);
  });

  it("leaves the query string untouched when it is off", () => {
    for (const realtimeOnly of [false, undefined]) {
      expect(
        createDataFilterQueryString({ ...base, realtimeOnly }),
      ).not.toMatch(/realtimeOnly/);
    }
  });
});

describe("formatSizeEstimate", () => {
  it("marks an estimate with a tilde", () => {
    expect(formatSizeEstimate(1024)).toBe("~1KB");
    expect(formatSizeEstimate(0)).toBe("~0B");
  });

  it("writes French sizes in octets with a decimal comma", () => {
    expect(formatSizeEstimate(1.67 * 1024 ** 3, "fr")).toBe("~1,67Go");
    expect(formatSizeEstimate(0, "fr")).toBe("~0o");
    expect(formatSize(1.5 * 1024 ** 2, "fr")).toBe("1,5 Mo");
    expect(formatSize(1.5 * 1024 ** 2, "en")).toBe("1.5 MB");
  });

  it("shows a missing estimate as a dash, not zero bytes", () => {
    expect(formatSizeEstimate(null)).toBe("—");
    expect(formatSizeEstimate(undefined)).toBe("—");
  });
});

describe("sumSizeEstimates", () => {
  it("sums known sizes", () => {
    expect(sumSizeEstimates([1, 2])).toEqual({ size: 3, partial: false });
  });

  it("leaves out missing sizes and flags the total as partial", () => {
    expect(sumSizeEstimates([5, null])).toEqual({ size: 5, partial: true });
  });

  it("has no total when no size is known", () => {
    expect(sumSizeEstimates([null, null])).toEqual({
      size: null,
      partial: false,
    });
  });
});

describe("generateColorStops", () => {
  it.each([
    [1, 1500],
    [1, 2047],
    [1, 100],
    [3, 95_000],
  ])("keeps every colour of a log ramp over [%d, %d]", (lo, hi) => {
    const stops = generateColorStops(colorScale, [lo, hi]);
    expect(stops.map((s) => s.color)).toEqual(colorScale);
    stops
      .slice(1)
      .forEach((s, i) => expect(s.stop).toBeGreaterThan(stops[i].stop));
    expect(stops[0].stop).toBe(lo);
    expect(stops.at(-1).stop).toBe(hi);
  });

  it("samples the upper two thirds of the ramp across a narrow range", () => {
    const last = colorScale.length - 1;
    const first = Math.round(last / 3);
    const stops = generateColorStops(colorScale, [1, 3]);
    expect(stops.map((s) => s.stop)).toEqual([1, 2, 3]);
    expect(stops.map((s) => s.color)).toEqual([
      colorScale[first],
      colorScale[Math.round((first + last) / 2)],
      colorScale[last],
    ]);
  });

  it("gives a one-value range the top colour", () => {
    expect(generateColorStops(colorScale, [4, 4])).toEqual([
      { stop: 4, color: colorScale.at(-1) },
    ]);
  });
});

describe("formatDepthRange", () => {
  it("drops float noise: tenths near the surface, whole metres below 10 m", () => {
    expect(formatDepthRange(0.079366, 9701.095795)).toBe("0.1 – 9701 m");
    expect(formatDepthRange(1.9791, 691.5805)).toBe("2 – 692 m");
  });

  it("collapses a range that rounds to one depth", () => {
    expect(formatDepthRange(0, 0.02)).toBe("0 m");
  });

  it("has nothing to say without depths", () => {
    expect(formatDepthRange(null, undefined)).toBeUndefined();
  });
});

describe("viewportCountRange", () => {
  it("ramps to the 99th percentile and keeps the true max for the legend", () => {
    const counts = [...Array.from({ length: 199 }, (_, i) => i + 1), 1e9];
    // p99 of 200 cells is the 198th smallest (198), snapped up to 200.
    expect(viewportCountRange(counts)).toEqual([1, 200, 1e9]);
  });

  it("is the plain min/max when too few cells to clamp", () => {
    expect(viewportCountRange([40, 7, 900])).toEqual([7, 1000, 900]);
  });

  it("has no range without counts", () => {
    expect(viewportCountRange([])).toBeUndefined();
  });
});
