// What to draw for a record: the axis every panel shares, which way the panels
// stack, and the default panels. CDM_LAYOUTS below holds one row per
// cdm_data_type, after CDE_Graphs_SANDBOX.png.
//
// Pure (no React, no Plotly): DatasetPreview asks whether a plot is possible
// before mounting the lazy chunk.

import {
  idVariablesFor,
  isDownwardVertical,
  isPresent,
  isTimeLike,
  measurementsOf,
  preferWithData,
} from "./previewVariables.js";
import {
  instantOf,
  POSITION_INDEX_COLUMN,
  timeCoordinateOf,
} from "./previewTrackIndex.js";
import {
  EUCLIDEAN_DISTANCE_COLUMN,
  TOTAL_DISTANCE_TRAVELED_COLUMN,
} from "./previewTrackDistance.js";

export const COLUMNS = "columns"; // profiles: panels across, shared Y
export const ROWS = "rows"; // timeseries: panels stacked, shared X

// A colour list naming no column: every panel shaded by its own values, opted
// into from the pane. `*` cannot occur in an ERDDAP variable name.
export const SELF_COLOR = "*";

const find = (variables, predicate) => (variables || []).find(predicate);

export const verticalCoordinate = (variables) =>
  find(
    variables,
    (variable) =>
      variable.kind === "coordinate" &&
      (variable.axis === "Z" ||
        variable.standardName === "depth" ||
        variable.standardName === "altitude" ||
        variable.columnName.toLowerCase() === "depth"),
  );

// Whichever of latitude / longitude moves more over the record: the other would
// collapse the plot onto a single value.
function trackCoordinate(variables, data) {
  const candidates = ["longitude", "latitude"]
    .map((standardName) =>
      find(
        variables,
        (variable) =>
          variable.kind === "coordinate" &&
          variable.standardName === standardName,
      ),
    )
    .filter(Boolean);
  if (candidates.length < 2 || !data || !data.length) return candidates[0];

  const spanOf = (variable) => {
    let min = Infinity;
    let max = -Infinity;
    data.forEach((row) => {
      const value = Number(row[variable.columnName]);
      if (!Number.isFinite(value)) return;
      if (value < min) min = value;
      if (value > max) max = value;
    });
    return max > min ? max - min : 0;
  };
  return spanOf(candidates[1]) > spanOf(candidates[0])
    ? candidates[1]
    : candidates[0];
}

// The index when trackIndexFor built one, which is the usual case. Without it —
// a track with no time to rank by — the coordinate that moves furthest is still
// a better axis than nothing.
function trackAxisFor(variables, data) {
  return (
    find(
      variables,
      (variable) => variable.columnName === POSITION_INDEX_COLUMN,
    ) ||
    trackCoordinate(variables, data) ||
    timeCoordinateOf(variables)
  );
}

// The computed axes a track offers, in the order the axis lists show them.
const TRACK_AXIS_COLUMNS = [
  POSITION_INDEX_COLUMN,
  TOTAL_DISTANCE_TRAVELED_COLUMN,
  EUCLIDEAN_DISTANCE_COLUMN,
];
// Time or a track: the axes a record runs along.
export const isAlongAxis = (variable) =>
  Boolean(variable) &&
  (TRACK_AXIS_COLUMNS.includes(variable.columnName) || isTimeLike(variable));

// Several colour columns repeat the panels down when time or a track runs
// across them (wide plots), across when a depth runs down them (tall ones),
// otherwise as the cdm_data_type's layout says.
export function colorRowsFor(plan, xVariables, yVariables) {
  if (xVariables.some(isAlongAxis)) return true;
  if (yVariables.some(isDownwardVertical)) return false;
  return Boolean(plan && plan.colorRows);
}

const trackLeadingAxes = (variables) =>
  TRACK_AXIS_COLUMNS.map((columnName) =>
    find(variables, (variable) => variable.columnName === columnName),
  );
const timeLeadingAxis = (variables) => [timeCoordinateOf(variables)];

// One row per plottable cdm_data_type: how its panels stack, which axis they
// share, which columns head the axis lists, and what the search was looking for
// when a record has none. A seventh type is one row here and nowhere else —
// this table is what `defaultVisFor` means by plottable and what the blocker
// message names.
//
// Point needs nothing beyond its first measurement: the shared axis is always
// excluded from the panel set, so "variable 1 on x, the rest as panels" falls
// out of pointing the shared axis at a measurement.
//
// `colorRows` stacks several colour columns as rows of the panel grid rather
// than columns when the axes drawn do not decide it (colorRowsFor).
// `sectionVerticalFor` names the depth a record opens as a section against:
// time (else its track) across, depth down, shaded by its EOVs. A glider is
// published as a plain Trajectory, so a track whose depth varies is one too.
const CDM_LAYOUTS = {
  Profile: {
    defaultPanelCount: 3,
    orientation: COLUMNS,
    wanted: "vertical",
    sharedAxisFor: verticalCoordinate,
  },
  TimeSeriesProfile: {
    defaultPanelCount: 3,
    orientation: COLUMNS,
    wanted: "vertical",
    sharedAxisFor: verticalCoordinate,
    leadingAxesFor: timeLeadingAxis,
    colorRows: true,
    sectionVerticalFor: verticalCoordinate,
  },
  TrajectoryProfile: {
    defaultPanelCount: 3,
    orientation: COLUMNS,
    wanted: "vertical",
    sharedAxisFor: verticalCoordinate,
    leadingAxesFor: trackLeadingAxes,
    colorRows: true,
    sectionVerticalFor: verticalCoordinate,
  },
  TimeSeries: {
    defaultPanelCount: 3,
    orientation: ROWS,
    wanted: "time",
    sharedAxisFor: timeCoordinateOf,
    leadingAxesFor: timeLeadingAxis,
  },
  Trajectory: {
    defaultVis: "map",
    orientation: ROWS,
    wanted: "track",
    sharedAxisFor: trackAxisFor,
    leadingAxesFor: trackLeadingAxes,
    sectionVerticalFor: (variables) => {
      const vertical = verticalCoordinate(variables);
      return vertical && vertical.varies ? vertical : null;
    },
  },
  Point: {
    orientation: ROWS,
    wanted: "measurement",
    sharedAxisFor: (variables) => preferWithData(measurementsOf(variables))[0],
  },
};

// A line joining a section's casts zigzags across it.
const SECTION_MODE = "markers";
const SECTION_COLOR_COUNT = 3;

const layoutFor = (dataset) =>
  CDM_LAYOUTS[(dataset && dataset.cdm_data_type) || ""] || null;

// Which direction each axis control runs in, which picks its caption: X is
// always the horizontal one and Y the vertical one. A profile's shared depth
// axis is the vertical one with the panels across it, a trajectory's shared
// track axis is the horizontal one with the panels stacked up it.
export function axisDirectionsFor(orientation) {
  return orientation === COLUMNS
    ? { x: "vertical", y: "horizontal" }
    : { x: "horizontal", y: "vertical" };
}

const coordinatesOf = (variables) =>
  (variables || []).filter((variable) => variable.kind === "coordinate");

// Every column, each once, in the order given.
const uniqueColumns = (variables) => [
  ...new Map(
    variables
      .filter(Boolean)
      .map((variable) => [variable.columnName, variable]),
  ).values(),
];

// Every column offerable as the shared axis, most plausible first: the type's
// own leading axes, then the coordinates the layouts assume, then the
// measurements so "salinity against temperature" stays reachable, then the rest
// (ids, flags, text), which Plotly draws as categories.
export function sharedCandidatesFor(variables, dataset) {
  const layout = layoutFor(dataset);
  const leading =
    layout && layout.leadingAxesFor ? layout.leadingAxesFor(variables) : [];
  return uniqueColumns([
    ...leading,
    ...coordinatesOf(variables),
    ...measurementsOf(variables),
    ...(variables || []),
  ]);
}

// What can carry the colour dimension: the coordinates and measurements a ramp
// can order — a station id says nothing by sorting after another one. Time
// stays: it is TEXT in ERDDAP's JSON rather than a number, and it is the most
// useful third dimension a profile or a track has.
export function colorCandidatesFor(variables) {
  return [...coordinatesOf(variables), ...measurementsOf(variables)].filter(
    (variable) => variable.isNumeric || isTimeLike(variable),
  );
}

// Where a measurement was taken, never what it measured. Excluded from the
// fallback below: a transect plotted against its own longitude says nothing the
// map is not already showing.
const isHorizontalPosition = (variable) =>
  variable.axis === "X" ||
  variable.axis === "Y" ||
  variable.standardName === "latitude" ||
  variable.standardName === "longitude";

// Every column this record can put in a panel, given the axis the panels share:
// the measurements first, as the usual pick, then everything else.
export function panelCandidatesFor(variables, sharedAxis, dataset) {
  return uniqueColumns([
    ...measurementsOf(variables),
    ...sharedCandidatesFor(variables, dataset),
  ]).filter((variable) => variable.columnName !== sharedAxis);
}

// What a record opens on, given the axis the panels share.
//
// Normally the measurements, which is what `measurement` means. The fallback is
// for a record that MEASURES ITS OWN VERTICAL COORDINATE — ismerOsl002 sounds a
// transect, so its quantity is sea_floor_depth (axis Z, hence a coordinate) and
// its abscissa is distance. Such a record has no measurement left once the
// depth becomes the shared axis, and refusing to draw it was wrong: the
// coordinate is the data. Only reached when the primary list is empty, so a
// record with measurements is untouched.
function defaultPanelCandidatesFor(variables, sharedAxis) {
  const notShared = (variable) =>
    !sharedAxis || variable.columnName !== sharedAxis;
  const measurements = measurementsOf(variables).filter(notShared);
  if (measurements.length) return preferWithData(measurements);
  return preferWithData(
    (variables || []).filter(
      (variable) =>
        variable.kind === "coordinate" &&
        variable.isNumeric &&
        notShared(variable) &&
        !isHorizontalPosition(variable),
    ),
  );
}

// Depth or pressure drawn against the shared axis only restates the vertical
// coordinate.
const VERTICAL_NAME = /depth|pressure/i;
const isVerticalLike = (variable) =>
  isDownwardVertical(variable) ||
  VERTICAL_NAME.test(variable.standardName || "");

const numberOf = (value) =>
  value === null || value === undefined || value === "" ? null : Number(value); // Number() reads these as 0

// Two sensors logging the same values (a primary and its backup) draw one
// curve twice.
const sameValuesIn = (data, a, b) =>
  (data || []).every((row) => row[a.columnName] === row[b.columnName]);

const LINEAR_R = 0.999;

// A column that is a straight line in the shared axis (a counter, a pressure
// against depth) draws nothing worth opening on. |r| close to 1, from rows
// where both hold a number; fewer than three such rows say nothing either.
function isLinearIn(data, variable, shared) {
  const readShared = isTimeLike(shared) ? instantOf : numberOf;
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  (data || []).forEach((row) => {
    const x = readShared(row[shared.columnName]);
    const y = numberOf(row[variable.columnName]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    n += 1;
    sx += x;
    sy += y;
    sxx += x * x;
    syy += y * y;
    sxy += x * y;
  });
  if (n < 3) return true;
  const cov = n * sxy - sx * sy;
  const varX = n * sxx - sx * sx;
  const varY = n * syy - sy * sy;
  if (varX <= 0 || varY <= 0) return true;
  return Math.abs(cov) / Math.sqrt(varX * varY) > LINEAR_R;
}

// Weather a buoy logs beside the ocean: never mapped to an EOV, so without this a
// station whose columns start with wind opened on wind, not on the water.
const ATMOSPHERIC =
  /^(wind|eastward_wind|northward_wind|air_|surface_air|dew_point|relative_humidity|precipitation|rainfall|visibility)/;
const isAtmospheric = (variable) =>
  ATMOSPHERIC.test(variable.standardName || "") ||
  /\b(wind|air temp|humidity|barometric)/i.test(
    `${variable.columnName} ${variable.longName || ""}`.replace(/_/g, " "),
  );

// An EOV first: the dataset's first_eov_column when plottable, else any column
// mapped to an EOV, else the first candidate that is not weather. Up to `count` of them when the
// rows show which vary — leaving out depth, pressure, straight lines and a
// second column of an already-picked standard_name (a backup sensor, a second
// calibration); otherwise, or when none is left, the single first pick.
function defaultPanelsFor(dataset, variables, data, shared, count) {
  const candidates = defaultPanelCandidatesFor(
    variables,
    shared && shared.columnName,
  );
  if (!candidates.length) return [];
  const isEov = (variable) => variable.eovs && variable.eovs.length;
  const preferred =
    (dataset &&
      dataset.first_eov_column &&
      candidates.find(
        (variable) => variable.columnName === dataset.first_eov_column,
      )) ||
    candidates.find(isEov) ||
    candidates.find((variable) => !isAtmospheric(variable)) ||
    candidates[0];
  const ordered = uniqueColumns([
    preferred,
    ...candidates.filter(isEov),
    ...candidates.filter((variable) => !isAtmospheric(variable)),
    ...candidates,
  ]);
  const varying = [];
  for (const variable of ordered) {
    if (varying.length >= count) break;
    if (
      variable.varies &&
      !isVerticalLike(variable) &&
      !varying.some(
        (picked) =>
          (variable.standardName &&
            picked.standardName === variable.standardName) ||
          sameValuesIn(data, picked, variable),
      ) &&
      !isLinearIn(data, variable, shared)
    ) {
      varying.push(variable);
    }
  }
  return count > 1 && varying.length
    ? varying.map((variable) => variable.columnName)
    : [preferred.columnName];
}

// Why a record has no plan. Four codes rather than one "not plottable", because
// two records of the SAME cdm_data_type routinely differ: one publisher's ERDDAP
// declares the coordinate metadata and the next one's does not, and only the
// code says which column was missing.
export const PLOT_BLOCKED = {
  NO_COLUMNS: "noColumns",
  UNSUPPORTED_TYPE: "unsupportedType",
  NO_SHARED_AXIS: "noSharedAxis",
  NO_MEASUREMENTS: "noMeasurements",
};

// Rows holding the column and at least one of the panels.
const rowsSharedWith = (data, column, panels) =>
  (data || []).filter(
    (row) =>
      isPresent(row[column]) && panels.some((panel) => isPresent(row[panel])),
  ).length;

// Read the same way as depth, so they win a tie.
const METRE_LIKE_UNITS = new Set(["m", "dbar", "decibar"]);

// A Slocum glider logs its navigation and its CTD on separate rows: depth on
// one, temperature and pressure on the other. Drawn against a depth that never
// shares a row with them, the panels hold no point, so the vertical column sharing the most rows with them stands in.
// The vertical axis given when it already shares one, or nothing does better.
export function colocatedVerticalFor(variables, data, vertical, panels) {
  if (
    !panels.length ||
    !isDownwardVertical(find(variables, (v) => v.columnName === vertical)) ||
    rowsSharedWith(data, vertical, panels)
  ) {
    return vertical;
  }
  let best = null;
  let bestRows = 0;
  (variables || []).forEach((variable) => {
    if (
      variable.columnName === vertical ||
      panels.includes(variable.columnName) ||
      !variable.isNumeric ||
      !isDownwardVertical(variable)
    ) {
      return;
    }
    const rows = rowsSharedWith(data, variable.columnName, panels);
    if (
      rows > bestRows ||
      (rows > 0 &&
        rows === bestRows &&
        METRE_LIKE_UNITS.has(variable.unit) &&
        !METRE_LIKE_UNITS.has(best.unit))
    ) {
      best = variable;
      bestRows = rows;
    }
  });
  return best ? best.columnName : vertical;
}

// One walk, two readings: the plan when there is one, otherwise what stopped it.
// Shared so the answer and the excuse can never disagree about what is missing.
function planOrBlockerFor(dataset, variables, data, oneProfile) {
  const columns = (variables || []).map((variable) => variable.columnName);
  const cdmDataType = (dataset && dataset.cdm_data_type) || "";
  const blocked = (code, rest) => ({
    blocker: { code, cdmDataType, columns, ...rest },
  });

  if (!dataset || !variables || !variables.length) {
    return blocked(PLOT_BLOCKED.NO_COLUMNS);
  }
  const layout = layoutFor(dataset);
  if (!layout) {
    return blocked(PLOT_BLOCKED.UNSUPPORTED_TYPE);
  }

  const shared = layout.sharedAxisFor(variables, data);
  if (!shared) {
    return blocked(PLOT_BLOCKED.NO_SHARED_AXIS, { wanted: layout.wanted });
  }

  const panelDefaults = defaultPanelsFor(
    dataset,
    variables,
    data,
    shared,
    layout.defaultPanelCount || 1,
  );
  if (!panelDefaults.length) return blocked(PLOT_BLOCKED.NO_MEASUREMENTS);

  const vertical =
    layout.sectionVerticalFor && layout.sectionVerticalFor(variables);
  const across =
    vertical &&
    (timeCoordinateOf(variables) ||
      layout.leadingAxesFor(variables).find(Boolean));
  if (across) {
    const colorDefaults = defaultPanelsFor(
      dataset,
      variables,
      data,
      across,
      SECTION_COLOR_COUNT,
    ).filter((columnName) =>
      colorCandidatesFor(variables).some(
        (variable) => variable.columnName === columnName,
      ),
    );
    // One cast of a section has no "across": it is drawn as a profile, each
    // variable against depth, still shaded by the section's first colour.
    if (oneProfile) {
      return {
        plan: {
          ...planFrom(dataset, COLUMNS, vertical, variables, panelDefaults),
          colorDefaults: colorDefaults.slice(0, 1),
          defaultMode: SECTION_MODE,
        },
      };
    }
    const down = colocatedVerticalFor(
      variables,
      data,
      vertical.columnName,
      colorDefaults,
    );
    return {
      plan: {
        ...planFrom(dataset, ROWS, across, variables, [down]),
        colorDefaults,
        defaultMode: SECTION_MODE,
      },
    };
  }

  return {
    plan: planFrom(
      dataset,
      layout.orientation,
      shared,
      variables,
      panelDefaults,
    ),
  };
}

// What stopped this record from being plotted, or null when nothing did.
export function plotBlockerFor(dataset, variables, data) {
  return planOrBlockerFor(dataset, variables, data).blocker || null;
}

// null when this record cannot be plotted — the caller shows the table, which is
// what Grid and any unrecognised cdm_data_type get, and plotBlockerFor above
// says which of the four reasons applied.
// `oneProfile`: a single cast of a TimeSeriesProfile or TrajectoryProfile is
// drawn, not the section.
export function facetPlanFor(dataset, variables, data, { oneProfile } = {}) {
  return planOrBlockerFor(dataset, variables, data, oneProfile).plan || null;
}

function planFrom(dataset, orientation, shared, variables, panelDefaults) {
  return {
    orientation,
    sharedAxis: shared.columnName,
    sharedReversed: orientation === COLUMNS && isDownwardVertical(shared),
    sharedCandidates: sharedCandidatesFor(variables, dataset).map(
      (variable) => variable.columnName,
    ),
    titleColumns: idVariablesFor(variables).map(
      (variable) => variable.columnName,
    ),
    panelDefaults,
    colorDefaults: [],
    colorRows: Boolean(layoutFor(dataset)?.colorRows),
    defaultMode: null,
  };
}

// A column named in a link that this dataset lacks is dropped, not drawn empty.
// `excluded` is the shared axis, or every shared axis of a grid.
export function resolvePanels(panels, variables, excluded) {
  const available = new Set(
    (variables || []).map((variable) => variable.columnName),
  );
  const taken = new Set([].concat(excluded || []));
  const seen = new Set();
  return (panels || []).filter((columnName) => {
    if (taken.has(columnName)) return false;
    if (!available.has(columnName)) return false;
    if (seen.has(columnName)) return false;
    seen.add(columnName);
    return true;
  });
}

// Table or plot when the link says nothing. Decided from cdm_data_type alone,
// never the payload: /preview is async, so a column-based default would bounce
// from "table" to "plot" once rows landed. A plottable type with no plottable
// column is reported by plotBlockerFor instead.
export function defaultVisFor(dataset) {
  const layout = layoutFor(dataset);
  if (!layout) return "table";
  return layout.defaultVis || "plot";
}
