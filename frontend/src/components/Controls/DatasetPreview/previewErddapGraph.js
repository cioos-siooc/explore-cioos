// The preview plot as ERDDAP Make-A-Graph links: the same rows (the request
// /preview made) drawn by the source server. ERDDAP draws one X/Y pair with an
// optional colour, so a grid of panels hands over one link per panel.
//
// Pure: no React, no Plotly.

import { paletteFor } from "./erddapPalettes.js";
import { CONTOUR_MODE } from "./previewFacetFigure.js";

// tabledap has no contour; markers shaded by the same column are the nearest.
const ERDDAP_DRAW = {
  markers: "markers",
  lines: "lines",
  "markers+lines": "linesAndMarkers",
  [CONTOUR_MODE]: "markers",
};

/**
 * @param previewQuery the tabledap .json request /preview made
 * @param columnNames the columns ERDDAP returned; the track index and
 *   distances are computed here, so ERDDAP cannot draw them
 * @param colorColumns the hook's: the grid's colour columns, or with
 *   `selfColor` the panels that are shaded by their own values
 * @returns [{ x, y, color, url }], one per panel ERDDAP can draw
 */
export function erddapGraphsFor({
  previewQuery,
  columnNames,
  xColumns,
  yColumns,
  panels,
  colorColumns,
  selfColor,
  plotType,
  reversedYAxes,
  scales,
}) {
  const match = previewQuery?.match(/^(.*\/tabledap\/[^/?]+)\.json\?(.*)$/);
  if (!match) return [];
  const [, base, constraints] = match;
  const fromErddap = (column) =>
    Boolean(column) && columnNames.includes(column);

  const graphFor = (x, y, colorColumn) => {
    const color = fromErddap(colorColumn) ? colorColumn : null;
    const settings = [
      `.draw=${ERDDAP_DRAW[plotType] || "markers"}`,
      // min|max|ascending|scale; blanks leave ERDDAP its defaults.
      `.yRange=${encodeURIComponent(`||${!reversedYAxes.has(y)}|`)}`,
    ];
    // Only a ramp ERDDAP itself ships; otherwise the variable's own
    // colorBarPalette, which is what the preview defaults to too.
    if (color && paletteFor(scales[color])) {
      settings.push(`.colorBar=${encodeURIComponent(`${scales[color]}|||||`)}`);
    }
    const variables = [x, y, color].filter(Boolean).join(",");
    return {
      x,
      y,
      color,
      url: `${base}.graph?${variables}${constraints}&${settings.join("&")}`,
    };
  };

  return xColumns.flatMap((x) =>
    yColumns
      .filter((y) => fromErddap(x) && fromErddap(y))
      .flatMap((y) => {
        const panel = panels.includes(x) ? x : y;
        const colors = selfColor
          ? [colorColumns.includes(panel) ? panel : null]
          : colorColumns.length
            ? colorColumns
            : [null];
        return colors.map((color) => graphFor(x, y, color));
      }),
  );
}
