import { test } from "node:test";
import assert from "node:assert/strict";

import {
  autoScaleNameFor,
  COLOR_SCALES,
  DEFAULT_COLOR_SCALE,
  colorDimensionFor,
  colorScaleFor,
  colorScaleForVariable,
  normalizeColorScale,
  formatScalesParam,
  legendTicksFor,
  parseScalesParam,
  swatchStopsFor,
  timeTicksFor,
} from "./previewColorScales.js";
import { paletteFor, paletteColorFor } from "./erddapPalettes.js";
import { variablesFrom, byColumnName } from "./previewVariables.js";

const variable = (columnName, extra = {}) => ({
  columnName,
  isNumeric: true,
  ...extra,
});

// --- which scale a colour column is drawn in ---------------------------------

test("the publisher's own colorBarPalette is what a column opens in", () => {
  assert.deepEqual(
    colorScaleForVariable(variable("TE90_01", { palette: "KT_thermal" })),
    paletteFor("KT_thermal"),
  );
});

const VIRIDIS = colorScaleFor(DEFAULT_COLOR_SCALE);

test("a column declaring no palette is drawn in viridis", () => {
  assert.deepEqual(colorScaleForVariable(variable("depth")), VIRIDIS);
  assert.deepEqual(colorScaleForVariable(undefined), VIRIDIS);
});

test("a palette this build does not map falls back to viridis", () => {
  assert.deepEqual(
    colorScaleForVariable(variable("x", { palette: "BlueWhiteRed" })),
    VIRIDIS,
  );
});

test("every rainbow is drawn in viridis instead, however it was asked for", () => {
  for (const rainbow of ["Rainbow", "LightRainbow", "ReverseRainbow", "Jet"]) {
    // Declared by the dataset...
    assert.deepEqual(
      colorScaleForVariable(variable("x", { palette: rainbow })),
      VIRIDIS,
      rainbow,
    );
    // ...or asked for by a hand-edited link.
    assert.equal(normalizeColorScale(rainbow), null, rainbow);
  }
  assert.ok(!COLOR_SCALES.some((name) => name.includes("ainbow")));
});

test("the rainbow ban does not reach the solid colour a variable draws in", () => {
  // Deliberately asymmetric: no ramp is rendered there, only one stop of it, so
  // there is no banding to object to and a link's colours stay what they were.
  assert.equal(paletteColorFor("Rainbow"), "#0000ff");
});

test("the user's pick beats the variable's own palette", () => {
  assert.deepEqual(
    colorScaleForVariable(
      variable("x", { palette: "KT_thermal" }),
      "KT_haline",
    ),
    paletteFor("KT_haline"),
  );
});

test("a scale name this build does not offer is ignored, not passed on", () => {
  assert.equal(normalizeColorScale("Inferno"), null);
  assert.equal(normalizeColorScale(""), null);
  assert.equal(normalizeColorScale(undefined), null);
  assert.equal(normalizeColorScale(" Cividis "), "Cividis");
});

test("every scale goes as stops, plotly's own included", () => {
  // Viridis used to be handed over as a NAME, which was fine while Plotly drew
  // the bar. The legend beside the plot is a CSS gradient, and a name Plotly
  // resolves privately would be a second, different ramp next to the first.
  assert.deepEqual(colorScaleFor("KT_haline"), paletteFor("KT_haline"));
  ["Viridis", "Cividis"].forEach((name) => {
    assert.ok(Array.isArray(colorScaleFor(name)), name);
    assert.deepEqual(swatchStopsFor(name), colorScaleFor(name), name);
  });
});

test("every offered scale has stops to paint its swatch with", () => {
  COLOR_SCALES.forEach((name) => {
    const stops = swatchStopsFor(name);
    assert.ok(stops.length >= 2, name);
    assert.equal(stops[0][0], 0, name);
    assert.equal(stops[stops.length - 1][0], 1, name);
  });
});

// --- what the colour column contributes --------------------------------------

test("a numeric column becomes numbers, with the gaps kept as gaps", () => {
  const dimension = colorDimensionFor(variable("depth"), [
    { depth: "1.5" },
    { depth: "NaN" },
    { depth: 3 },
  ]);
  assert.deepEqual(dimension.values, [1.5, null, 3]);
  assert.deepEqual(dimension.hoverValues, dimension.values);
  assert.equal(dimension.ticks, null);
});

test("a time column becomes epoch milliseconds, keeping the timestamps for hover", () => {
  const time = variable("time", { isNumeric: false, unit: "UTC" });
  const dimension = colorDimensionFor(time, [
    { time: "2025-09-16T17:35:26Z" },
    { time: "2025-09-16T18:35:26Z" },
  ]);
  assert.deepEqual(dimension.values, [
    Date.parse("2025-09-16T17:35:26Z"),
    Date.parse("2025-09-16T18:35:26Z"),
  ]);
  assert.deepEqual(dimension.hoverValues, [
    "2025-09-16T17:35:26Z",
    "2025-09-16T18:35:26Z",
  ]);
});

test("a colourbar over time is ticked in timestamps, not in milliseconds", () => {
  const hour = timeTicksFor([
    Date.parse("2025-09-16T17:00:00Z"),
    Date.parse("2025-09-16T20:00:00Z"),
  ]);
  assert.equal(hour.tickmode, "array");
  assert.deepEqual(hour.ticktext, ["17:00", "18:00", "19:00", "20:00"]);

  const season = timeTicksFor([
    Date.parse("2025-06-01T00:00:00Z"),
    Date.parse("2025-09-01T00:00:00Z"),
  ]);
  assert.deepEqual(season.ticktext, [
    "2025-06-01",
    "2025-07-01",
    "2025-08-01",
    "2025-09-01",
  ]);
});

test("one instant in time is no range, so it takes no ticks", () => {
  assert.equal(timeTicksFor([1, 1, 1]), null);
  assert.equal(timeTicksFor([]), null);
});

test("a string column carries no colour dimension at all", () => {
  const station = variable("station_id", { isNumeric: false });
  assert.equal(colorDimensionFor(station, [{ station_id: "PMZA-RIKI" }]), null);
});

test("a column that is all gaps carries none either", () => {
  assert.equal(
    colorDimensionFor(variable("depth"), [
      { depth: "" },
      { depth: null },
      { depth: "NaN" },
      {},
    ]),
    null,
  );
  assert.equal(colorDimensionFor(variable("depth"), []), null);
  assert.equal(colorDimensionFor(undefined, [{ depth: 1 }]), null);
});

// --- the colour range ---------------------------------------------------------

const rows = (name, ...values) => values.map((value) => ({ [name]: value }));

test("the colour range is the publisher's colorBar bounds, until fit to the data", () => {
  const temperature = variable("TEMP", { cmin: 0, cmax: 32 });
  const data = rows("TEMP", 4, 9);
  assert.deepEqual(colorDimensionFor(temperature, data).range, [0, 32]);
  assert.deepEqual(
    colorDimensionFor(temperature, data, { fit: true }).range,
    [4, 9],
  );
});

test("without both bounds the range is the data's own", () => {
  const data = rows("TEMP", 4, 9);
  assert.deepEqual(colorDimensionFor(variable("TEMP"), data).range, [4, 9]);
  assert.deepEqual(
    colorDimensionFor(variable("TEMP", { cmin: 0 }), data).range,
    [4, 9],
  );
  assert.deepEqual(
    colorDimensionFor(variable("TEMP", { cmin: 5, cmax: 5 }), data).range,
    [4, 9],
  );
});

test("a constant column still gets the publisher's range to sit in", () => {
  const temperature = variable("TEMP", { cmin: 0, cmax: 32 });
  assert.deepEqual(
    colorDimensionFor(temperature, rows("TEMP", 4, 4), { fit: true }).range,
    [0, 32],
  );
});

test("a diverging ramp centres a fitted range on zero", () => {
  const velocity = variable("u", { palette: "KT_balance" });
  assert.deepEqual(
    colorDimensionFor(velocity, rows("u", -0.1, 0.4)).range,
    [-0.4, 0.4],
  );
  assert.deepEqual(
    colorDimensionFor(variable("u"), rows("u", -0.1, 0.4), {
      scale: "KT_curl",
    }).range,
    [-0.4, 0.4],
  );
});

test("symmetric bounds centre a fitted range only when the data crosses zero", () => {
  const velocity = variable("u", { cmin: -0.5, cmax: 0.5 });
  assert.deepEqual(
    colorDimensionFor(velocity, rows("u", -0.1, 0.4), { fit: true }).range,
    [-0.4, 0.4],
  );
  const depth = variable("depth", { cmin: -8000, cmax: 8000 });
  assert.deepEqual(
    colorDimensionFor(depth, rows("depth", 2, 150), { fit: true }).range,
    [2, 150],
  );
});

test("a Log colourBarScale is still drawn linearly", () => {
  // Recorded rather than implemented: see the comment in previewColorScales.js.
  const table = {
    columnNames: ["chlorophyll"],
    columnTypes: ["float"],
    columnUnits: ["mg/m^3"],
    columnMeta: [
      {
        name: "chlorophyll",
        colorBarScale: "Log",
        colorBarPalette: "KT_algae",
      },
    ],
  };
  const chlorophyll = byColumnName(variablesFrom(table, {})).get("chlorophyll");
  assert.equal(chlorophyll.colorBarScale, "Log");
  assert.deepEqual(colorScaleForVariable(chlorophyll), paletteFor("KT_algae"));
  assert.deepEqual(
    colorDimensionFor(chlorophyll, [{ chlorophyll: 1 }, { chlorophyll: 100 }])
      .values,
    [1, 100],
  );
});

test("the automatic choice is a name the picker can show, and agrees with the scale", () => {
  const thermal = variable("TE90_01", { palette: "KT_thermal" });
  assert.equal(autoScaleNameFor(thermal), "KT_thermal");
  assert.equal(autoScaleNameFor(variable("depth")), DEFAULT_COLOR_SCALE);
  assert.equal(
    autoScaleNameFor(variable("x", { palette: "Rainbow" })),
    DEFAULT_COLOR_SCALE,
  );
  COLOR_SCALES.forEach((name) => {
    assert.deepEqual(
      colorScaleForVariable(variable("x", { palette: name })),
      colorScaleFor(autoScaleNameFor(variable("x", { palette: name }))),
      name,
    );
  });
});

// --- per-variable colour scales, in a link -----------------------------------

test("per-variable scales round-trip through the link", () => {
  const scales = { TE90_01: "KT_thermal", PSAL_01: "Cividis" };
  const param = formatScalesParam(scales);
  assert.equal(param, "PSAL_01~Cividis,TE90_01~KT_thermal");
  assert.deepEqual(parseScalesParam(param), scales);
});

test("an unknown scale, a rainbow or an unknown column is dropped", () => {
  assert.deepEqual(
    parseScalesParam(
      "TE90_01~Jet,PSAL_01~Nope,GONE~Viridis,DOXY~KT_deep",
      (columnName) => columnName !== "GONE",
    ),
    { DOXY: "KT_deep" },
  );
});

test("no override at all deletes the param", () => {
  assert.equal(formatScalesParam({}), null);
  assert.equal(formatScalesParam({ TE90_01: "Rainbow" }), null);
});

test("the legend keeps the record's extent at its ends and round ticks between", () => {
  const ticks = legendTicksFor({ range: [-0.7867, -0.02933] });
  assert.deepEqual(
    ticks.map(({ text }) => text),
    ["-0.7867", "-0.6", "-0.4", "-0.2", "-0.02933"],
  );
  assert.equal(ticks[0].position, 0);
  assert.equal(ticks.at(-1).position, 1);
});

test("a round tick crowding an end of the legend is left out", () => {
  const texts = legendTicksFor({ range: [0.05, 3] }).map(({ text }) => text);
  assert.deepEqual(texts, ["0.05", "1", "2", "3"]);
});
