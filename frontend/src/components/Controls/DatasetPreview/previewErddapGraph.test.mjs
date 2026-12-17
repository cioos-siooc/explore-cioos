import { test } from "node:test";
import assert from "node:assert/strict";

import { erddapGraphsFor } from "./previewErddapGraph.js";

const QUERY =
  "https://erddap.example/erddap/tabledap/ctd.json?&profile=~%22a%22&time>2024-01-01T00:00:00Z";
const BASE = {
  previewQuery: QUERY,
  columnNames: ["profile", "time", "depth", "TEMP", "PSAL"],
  xColumns: ["TEMP"],
  yColumns: ["depth"],
  panels: ["TEMP"],
  colorColumns: [],
  selfColor: false,
  plotType: "markers+lines",
  reversedYAxes: new Set(["depth"]),
  scales: {},
};
const urls = (options) =>
  erddapGraphsFor({ ...BASE, ...options }).map((graph) => graph.url);

test("draws the panel over the preview's own constraints", () => {
  assert.deepEqual(urls(), [
    "https://erddap.example/erddap/tabledap/ctd.graph?TEMP,depth" +
      "&profile=~%22a%22&time>2024-01-01T00:00:00Z" +
      "&.draw=linesAndMarkers&.yRange=%7C%7Cfalse%7C",
  ]);
});

test("one graph per panel, whichever axis holds them", () => {
  assert.deepEqual(
    erddapGraphsFor({
      ...BASE,
      xColumns: ["TEMP", "PSAL"],
      panels: ["TEMP", "PSAL"],
    }).map(({ x, y }) => `${x}|${y}`),
    ["TEMP|depth", "PSAL|depth"],
  );
  assert.deepEqual(
    erddapGraphsFor({
      ...BASE,
      xColumns: ["time"],
      yColumns: ["TEMP", "PSAL"],
      panels: ["TEMP", "PSAL"],
      reversedYAxes: new Set(),
    }).map(({ x, y }) => `${x}|${y}`),
    ["time|TEMP", "time|PSAL"],
  );
});

test("one graph per colour column", () => {
  assert.deepEqual(
    erddapGraphsFor({ ...BASE, colorColumns: ["PSAL", "time"] }).map(
      (graph) => graph.color,
    ),
    ["PSAL", "time"],
  );
});

test("each panel shaded by itself when it can be", () => {
  assert.deepEqual(
    erddapGraphsFor({
      ...BASE,
      xColumns: ["TEMP", "PSAL"],
      panels: ["TEMP", "PSAL"],
      colorColumns: ["TEMP"],
      selfColor: true,
    }).map((graph) => graph.color),
    ["TEMP", null],
  );
});

test("a Y axis drawn upwards stays ascending", () => {
  assert.match(
    urls({ reversedYAxes: new Set() })[0],
    /&\.yRange=%7C%7Ctrue%7C$/,
  );
});

test("contour becomes markers, with a ramp ERDDAP ships", () => {
  const [url] = urls({
    colorColumns: ["PSAL"],
    plotType: "contour",
    scales: { PSAL: "KT_haline" },
  });
  assert.match(url, /\.graph\?TEMP,depth,PSAL&/);
  assert.match(url, /&\.draw=markers&/);
  assert.match(url, /&\.colorBar=KT_haline%7C%7C%7C%7C%7C$/);
});

test("a ramp only the preview has leaves ERDDAP's palette", () => {
  const [url] = urls({ colorColumns: ["PSAL"], scales: { PSAL: "Viridis" } });
  assert.doesNotMatch(url, /colorBar/);
});

test("a computed axis has no graph; a computed colour is dropped", () => {
  assert.deepEqual(
    erddapGraphsFor({
      ...BASE,
      xColumns: ["__position_index", "TEMP"],
    }).map((graph) => graph.x),
    ["TEMP"],
  );
  assert.match(
    urls({ colorColumns: ["__distance"] })[0],
    /\.graph\?TEMP,depth&/,
  );
});

test("no graph without a tabledap request", () => {
  assert.deepEqual(urls({ previewQuery: undefined }), []);
  assert.deepEqual(urls({ previewQuery: "https://obis.org/dataset/abc" }), []);
});
