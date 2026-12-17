import { test } from "node:test";
import assert from "node:assert/strict";

import { variablesFrom, withDataPresence } from "./previewVariables.js";
import {
  axisDirectionsFor,
  colocatedVerticalFor,
  colorCandidatesFor,
  colorRowsFor,
  facetPlanFor,
  panelCandidatesFor,
  plotBlockerFor,
  PLOT_BLOCKED,
  sharedCandidatesFor,
  resolvePanels,
  defaultVisFor,
  COLUMNS,
  ROWS,
  SELF_COLOR,
} from "./previewFacetPlan.js";
import {
  POSITION_INDEX_COLUMN,
  positionRowsFor,
  trackIndexFor,
} from "./previewTrackIndex.js";
import {
  EUCLIDEAN_DISTANCE_COLUMN,
  TOTAL_DISTANCE_TRAVELED_COLUMN,
  trackDistancesFor,
} from "./previewTrackDistance.js";
import {
  VIKING,
  VIKING_NO_META,
  VIKING_DATASET,
} from "./previewVariables.test.mjs";

const TRACK_DATASET = { ...VIKING_DATASET, cdm_data_type: "Trajectory" };

const planFor = (type, table = VIKING, data) =>
  facetPlanFor(
    { ...VIKING_DATASET, cdm_data_type: type },
    variablesFrom(table, { ...VIKING_DATASET, cdm_data_type: type }),
    data,
  );

test("a profile faces across, sharing a reversed depth axis", () => {
  const plan = planFor("Profile");
  assert.equal(plan.orientation, COLUMNS);
  assert.equal(plan.sharedAxis, "depth");
  assert.equal(plan.sharedReversed, true);
  assert.deepEqual(plan.colorDefaults, []);
  assert.equal(plan.defaultMode, null);
});

test("a record of many profiles opens as a section: time across, depth down, shaded by its EOVs", () => {
  for (const type of ["TimeSeriesProfile", "TrajectoryProfile"]) {
    const plan = planFor(type);
    assert.equal(plan.orientation, ROWS, type);
    assert.equal(plan.sharedAxis, "time", type);
    assert.deepEqual(plan.panelDefaults, ["depth"], type);
    assert.deepEqual(plan.colorDefaults, ["TE90_01"], type);
    assert.equal(plan.colorRows, true, type);
    assert.equal(plan.defaultMode, "markers", type);
  }
});

test("one profile of a section is drawn as a profile, keeping the section's colour", () => {
  for (const type of ["TimeSeriesProfile", "TrajectoryProfile"]) {
    const dataset = { ...VIKING_DATASET, cdm_data_type: type };
    const plan = facetPlanFor(dataset, variablesFrom(VIKING, dataset), [], {
      oneProfile: true,
    });
    assert.equal(plan.orientation, COLUMNS, type);
    assert.equal(plan.sharedAxis, "depth", type);
    assert.equal(plan.sharedReversed, true, type);
    assert.deepEqual(plan.panelDefaults, planFor("Profile").panelDefaults);
    assert.deepEqual(plan.colorDefaults, ["TE90_01"], type);
    assert.ok(!plan.colorDefaults.includes(SELF_COLOR), type);
  }
  // A Profile record is one cast already: nothing changes.
  const profile = { ...VIKING_DATASET, cdm_data_type: "Profile" };
  assert.deepEqual(
    facetPlanFor(profile, variablesFrom(VIKING, profile), [], {
      oneProfile: true,
    }).colorDefaults,
    [],
  );
});

test("a profile sharing a sea water pressure axis is reversed", () => {
  const table = {
    columnNames: ["PRES", "TEMP"],
    columnTypes: ["float", "float"],
    columnUnits: ["dbar", "degree_C"],
    columnMeta: [
      { name: "PRES", axis: "Z", standard_name: "sea_water_pressure" },
      { name: "TEMP", standard_name: "sea_water_temperature" },
    ],
  };
  const dataset = { cdm_data_type: "Profile" };
  const plan = facetPlanFor(dataset, variablesFrom(table, dataset));
  assert.equal(plan.sharedAxis, "PRES");
  assert.equal(plan.sharedReversed, true);
});

// A Slocum glider: depth on its navigation rows, pressure and the CTD on others.
const GLIDER = {
  columnNames: [
    "time",
    "depth",
    "sci_water_pressure",
    "pressure",
    "temperature",
    "m_battery",
  ],
  columnTypes: ["String", "double", "double", "double", "double", "double"],
  columnUnits: ["UTC", "m", "bar", "dbar", "Celsius", "volts"],
  columnMeta: [
    { name: "time", axis: "T", standard_name: "time" },
    { name: "depth", axis: "Z", standard_name: "depth" },
    { name: "sci_water_pressure", standard_name: "sea_water_pressure" },
    { name: "pressure", standard_name: "sea_water_pressure" },
    { name: "temperature", standard_name: "sea_water_temperature" },
    { name: "m_battery" },
  ],
};
const GLIDER_DATASET = { cdm_data_type: "TrajectoryProfile" };
const GLIDER_ROWS = [
  { time: "2026-11-16T14:06:01Z", depth: 10, m_battery: 14.1 },
  {
    time: "2026-11-16T14:06:16Z",
    sci_water_pressure: 1.1,
    pressure: 11,
    temperature: 4.2,
  },
  { time: "2026-11-16T14:07:01Z", depth: 20, m_battery: 14.0 },
  {
    time: "2026-11-16T14:07:16Z",
    sci_water_pressure: 2.1,
    pressure: 21,
    temperature: 3.9,
  },
];
const gliderColocated = (panels, vertical = "depth") =>
  colocatedVerticalFor(
    withDataPresence(variablesFrom(GLIDER, GLIDER_DATASET), GLIDER_ROWS),
    GLIDER_ROWS,
    vertical,
    panels,
  );

test("a depth sharing no row with the panels gives way to the pressure that does", () => {
  assert.equal(gliderColocated(["temperature"]), "pressure");
});

test("a depth sharing a row with any panel stays", () => {
  assert.equal(gliderColocated(["m_battery"]), "depth");
  assert.equal(gliderColocated(["m_battery", "temperature"]), "depth");
});

test("only a vertical axis is ever swapped", () => {
  assert.equal(gliderColocated(["temperature"], "time"), "time");
});

test("with nothing sharing a row, the vertical axis stays", () => {
  const rows = [{ depth: 10 }, { temperature: 4 }];
  const variables = withDataPresence(
    variablesFrom(
      {
        ...GLIDER,
        columnNames: ["depth", "temperature"],
        columnTypes: ["double", "double"],
        columnUnits: ["m", "Celsius"],
        columnMeta: [GLIDER.columnMeta[1], GLIDER.columnMeta[4]],
      },
      GLIDER_DATASET,
    ),
    rows,
  );
  assert.equal(
    colocatedVerticalFor(variables, rows, "depth", ["temperature"]),
    "depth",
  );
});

const trackPlanWithDepths = (depths) => {
  const dataset = { ...GLIDER_DATASET, cdm_data_type: "Trajectory" };
  const rows = depths.map((depth, index) => ({
    time: `2026-11-16T14:0${index}:00Z`,
    depth,
    pressure: depth + 0.1,
    temperature: 4 + (index % 2) / 10,
  }));
  return facetPlanFor(
    dataset,
    withDataPresence(variablesFrom(GLIDER, dataset), rows),
    rows,
  );
};

test("a trajectory whose depth varies (a glider) opens as a section", () => {
  const plan = trackPlanWithDepths([2, 10, 20]);
  assert.equal(plan.orientation, ROWS);
  assert.equal(plan.sharedAxis, "time");
  assert.deepEqual(plan.panelDefaults, ["depth"]);
  assert.deepEqual(plan.colorDefaults, ["temperature"]);
  assert.equal(plan.defaultMode, "markers");
});

test("a trajectory at one depth keeps its track layout", () => {
  const plan = trackPlanWithDepths([0, 0, 0]);
  assert.notDeepEqual(plan.panelDefaults, ["depth"]);
  assert.deepEqual(plan.colorDefaults, []);
  assert.equal(plan.defaultMode, null);
});

test("a timeseries stacks, sharing time, and is not reversed", () => {
  const plan = planFor("TimeSeries");
  assert.equal(plan.orientation, ROWS);
  assert.equal(plan.sharedAxis, "time");
  assert.equal(plan.sharedReversed, false);
});

test("a trajectory shares the position index when one was built", () => {
  const variables = variablesFrom(VIKING, TRACK_DATASET);
  const data = [
    { time: "2021-05-24T20:38:00Z", latitude: 47.57, longitude: -69.85 },
    { time: "2021-05-24T17:06:00Z", latitude: 47.61, longitude: -69.92 },
  ];
  const trackIndex = trackIndexFor(TRACK_DATASET, variables, data, "Position");
  const plan = facetPlanFor(
    TRACK_DATASET,
    [...variables, trackIndex.variable],
    positionRowsFor(data, trackIndex),
  );
  assert.equal(plan.orientation, ROWS);
  assert.equal(plan.sharedAxis, POSITION_INDEX_COLUMN);
  assert.equal(plan.sharedReversed, false);
  // Both coordinates stay offerable, so ?paxis=longitude still resolves and the
  // old axis is one dropdown pick away.
  assert.ok(plan.sharedCandidates.includes("longitude"));
  assert.ok(plan.sharedCandidates.includes("latitude"));
  // A coordinate, so it is never also a panel.
  assert.ok(!plan.panelDefaults.includes(POSITION_INDEX_COLUMN));
});

test("without an index a trajectory falls back to whichever of lon/lat moves", () => {
  // Mostly north-south: latitude spans 5 degrees, longitude 0.01.
  const northSouth = [
    { latitude: 45, longitude: -60.0 },
    { latitude: 50, longitude: -60.01 },
  ];
  assert.equal(
    planFor("Trajectory", VIKING, northSouth).sharedAxis,
    "latitude",
  );

  const eastWest = [
    { latitude: 45.0, longitude: -70 },
    { latitude: 45.01, longitude: -50 },
  ];
  assert.equal(planFor("Trajectory", VIKING, eastWest).sharedAxis, "longitude");
});

test("a trajectory with no rows yet still produces a plan", () => {
  // The payload is async; a plan that needed data would leave the first render
  // with nothing to draw.
  const plan = planFor("Trajectory");
  assert.ok(plan);
  assert.ok(["longitude", "latitude"].includes(plan.sharedAxis));
});

test("Point shares its first measurement, and that column is not also a panel", () => {
  const plan = planFor("Point");
  assert.equal(plan.orientation, ROWS);
  assert.equal(plan.sharedAxis, "TE90_01");
  assert.ok(!plan.panelDefaults.includes("TE90_01"));
});

test("Grid and unknown types have no plan — the caller shows the table", () => {
  assert.equal(planFor("Grid"), null);
  assert.equal(planFor("Other"), null);
  assert.equal(planFor(""), null);
});

test("no variables means no plan", () => {
  assert.equal(facetPlanFor(VIKING_DATASET, [], undefined), null);
  assert.equal(facetPlanFor(VIKING_DATASET, undefined, undefined), null);
  assert.equal(
    facetPlanFor(undefined, variablesFrom(VIKING, VIKING_DATASET)),
    null,
  );
});

test("the default panel is the dataset first_eov_column when it is plottable", () => {
  assert.deepEqual(planFor("Profile").panelDefaults, ["TE90_01"]);
});

test("an unplottable first_eov_column falls back to the first measurement", () => {
  const dataset = {
    ...VIKING_DATASET,
    cdm_data_type: "Profile",
    first_eov_column: "station_id", // a cf_role id, never a panel
  };
  const plan = facetPlanFor(dataset, variablesFrom(VIKING, dataset));
  assert.deepEqual(plan.panelDefaults, ["TE90_01"]);
});

test("a plan exists before any harvest has filled columnMeta", () => {
  const plan = planFor("Profile", VIKING_NO_META);
  assert.equal(plan.sharedAxis, "depth");
  assert.equal(plan.sharedReversed, true); // CF convention, no `positive` needed
  assert.deepEqual(plan.panelDefaults, ["TE90_01"]);
});

test("the X axis offers every column: coordinates, measurements, then the rest", () => {
  const candidates = sharedCandidatesFor(
    variablesFrom(VIKING, VIKING_DATASET),
    VIKING_DATASET,
  ).map((v) => v.columnName);
  assert.deepEqual(candidates, [
    "time",
    "obs_lat",
    "obs_lon",
    "latitude",
    "longitude",
    "depth",
    "TE90_01",
    "CNDC_01",
    "PRES_01",
    "PSAL_01",
    "FLOR_01",
    "DOXY_01",
    "station_id",
    "profile",
  ]);
});

// Time is not the first coordinate here, so only the type can lift it.
const DEPTH_FIRST = {
  columnNames: ["depth", "latitude", "longitude", "time", "temperature"],
  columnTypes: ["float", "float", "float", "String", "float"],
  columnUnits: ["m", "degrees_north", "degrees_east", "UTC", "degree_C"],
};

test("a timeseries lists time first on the X axis", () => {
  for (const type of ["TimeSeries", "TimeSeriesProfile"]) {
    const dataset = { ...VIKING_DATASET, cdm_data_type: type };
    const candidates = sharedCandidatesFor(
      variablesFrom(DEPTH_FIRST, dataset),
      dataset,
    ).map((v) => v.columnName);
    assert.equal(candidates[0], "time", type);
  }
  const profile = { ...VIKING_DATASET, cdm_data_type: "Profile" };
  assert.equal(
    sharedCandidatesFor(variablesFrom(DEPTH_FIRST, profile), profile)[0]
      .columnName,
    "depth",
  );
});

// Two profiles of two depths each, a degree of latitude apart.
const TRACK_PROFILE_ROWS = [
  { time: "2021-05-24T18:00:00Z", latitude: 1, longitude: 0, depth: 1 },
  { time: "2021-05-24T18:00:00Z", latitude: 1, longitude: 0, depth: 5 },
  { time: "2021-05-24T17:00:00Z", latitude: 0, longitude: 0, depth: 1 },
  { time: "2021-05-24T17:00:00Z", latitude: 0, longitude: 0, depth: 5 },
];

const trackVariablesFor = (dataset) => {
  const columns = variablesFrom(VIKING, dataset);
  return [
    ...columns,
    trackIndexFor(dataset, columns, TRACK_PROFILE_ROWS).variable,
    ...trackDistancesFor(dataset, columns, TRACK_PROFILE_ROWS).variables,
  ];
};

test("a track lists its index and both distances first on the X axis", () => {
  for (const type of ["Trajectory", "TrajectoryProfile"]) {
    const dataset = { ...VIKING_DATASET, cdm_data_type: type };
    const candidates = sharedCandidatesFor(
      trackVariablesFor(dataset),
      dataset,
    ).map((v) => v.columnName);
    assert.deepEqual(
      candidates.slice(0, 4),
      [
        POSITION_INDEX_COLUMN,
        TOTAL_DISTANCE_TRAVELED_COLUMN,
        EUCLIDEAN_DISTANCE_COLUMN,
        "time",
      ],
      type,
    );
  }
});

test("a trajectory profile opens on time, its index one pick away", () => {
  const dataset = { ...VIKING_DATASET, cdm_data_type: "TrajectoryProfile" };
  const plan = facetPlanFor(
    dataset,
    trackVariablesFor(dataset),
    TRACK_PROFILE_ROWS,
  );
  assert.equal(plan.sharedAxis, "time");
  assert.equal(plan.sharedCandidates[0], POSITION_INDEX_COLUMN);
  assert.deepEqual(plan.panelDefaults, ["depth"]);
  assert.deepEqual(plan.colorDefaults, ["TE90_01"]);
});

test("the Y axis offers the same columns as X, less the shared axis", () => {
  const dataset = { ...VIKING_DATASET, cdm_data_type: "Trajectory" };
  const variables = trackVariablesFor(dataset);
  const offeredOnX = sharedCandidatesFor(variables, dataset).map(
    (v) => v.columnName,
  );
  const offeredOnY = panelCandidatesFor(variables, "time", dataset).map(
    (v) => v.columnName,
  );
  assert.deepEqual(
    [...offeredOnY].sort(),
    offeredOnX.filter((columnName) => columnName !== "time").sort(),
  );
  assert.ok(offeredOnY.includes("station_id"));
  assert.ok(offeredOnY.includes(TOTAL_DISTANCE_TRAVELED_COLUMN));
});

test("resolvePanels drops the shared axis, unknown columns and duplicates", () => {
  const variables = variablesFrom(VIKING, VIKING_DATASET);
  assert.deepEqual(
    resolvePanels(
      ["TE90_01", "depth", "NOT_A_COLUMN", "PSAL_01", "TE90_01"],
      variables,
      "depth",
    ),
    ["TE90_01", "PSAL_01"],
  );
  assert.deepEqual(resolvePanels(undefined, variables, "depth"), []);
});

test("every variable the dataset has can be a panel at once", () => {
  const variables = variablesFrom(VIKING, VIKING_DATASET);
  const all = [
    "TE90_01",
    "CNDC_01",
    "PRES_01",
    "PSAL_01",
    "FLOR_01",
    "DOXY_01",
  ];
  assert.deepEqual(resolvePanels(all, variables, "depth"), all);
});

test("vis default comes from the type alone, never the payload", () => {
  for (const type of [
    "Profile",
    "TimeSeries",
    "TimeSeriesProfile",
    "TrajectoryProfile",
    "Point",
  ]) {
    assert.equal(defaultVisFor({ cdm_data_type: type }), "plot", type);
  }
  assert.equal(defaultVisFor({ cdm_data_type: "Trajectory" }), "map");
  assert.equal(defaultVisFor({ cdm_data_type: "Grid" }), "table");
  assert.equal(defaultVisFor({ cdm_data_type: "Other" }), "table");
  assert.equal(defaultVisFor(undefined), "table");
});

test("the plan names the cf_role columns, which is what titles the figure", () => {
  assert.deepEqual(planFor("TimeSeriesProfile").titleColumns, [
    "station_id",
    "profile",
  ]);
  assert.deepEqual(planFor("TimeSeries").titleColumns, [
    "station_id",
    "profile",
  ]);
  // Without columnMeta the roles come from the dataset's own *_id_variable fields.
  assert.deepEqual(planFor("TimeSeriesProfile", VIKING_NO_META).titleColumns, [
    "station_id",
    "profile",
  ]);
});

test("the orientation decides which control runs horizontally", () => {
  // A profile draws its shared depth axis down the side, so that control is Y.
  assert.deepEqual(axisDirectionsFor(COLUMNS), {
    x: "vertical",
    y: "horizontal",
  });
  assert.deepEqual(axisDirectionsFor(ROWS), {
    x: "horizontal",
    y: "vertical",
  });
  assert.deepEqual(
    axisDirectionsFor(planFor("Profile").orientation),
    axisDirectionsFor(COLUMNS),
  );
  assert.deepEqual(
    axisDirectionsFor(planFor("Trajectory").orientation),
    axisDirectionsFor(ROWS),
  );
});

// --- why a record refuses to plot --------------------------------------------

const blockerFor = (type, table = VIKING, data) => {
  const dataset = { ...VIKING_DATASET, cdm_data_type: type };
  return plotBlockerFor(dataset, variablesFrom(table, dataset), data);
};

test("a record that plots is not also blocked", () => {
  for (const type of ["Profile", "TimeSeries", "Trajectory", "Point"]) {
    assert.ok(planFor(type), type);
    assert.equal(blockerFor(type), null, type);
  }
});

test("no columns at all is its own answer, not a complaint about the type", () => {
  const empty = { columnNames: [], columnTypes: [], columnUnits: [] };
  assert.equal(blockerFor("Profile", empty).code, PLOT_BLOCKED.NO_COLUMNS);
  assert.equal(
    plotBlockerFor(undefined, undefined, undefined).code,
    PLOT_BLOCKED.NO_COLUMNS,
  );
});

test("an unplottable cdm_data_type is named, blank or not", () => {
  const grid = blockerFor("Grid");
  assert.equal(grid.code, PLOT_BLOCKED.UNSUPPORTED_TYPE);
  assert.equal(grid.cdmDataType, "Grid");
  assert.equal(blockerFor("").cdmDataType, "");
});

test("a plottable type missing its shared axis says which column it wanted", () => {
  // The reported symptom: same type, one record plots and the next does not,
  // because this publisher's ERDDAP declares no vertical coordinate.
  const noDepth = {
    columnNames: ["station", "temperature"],
    columnTypes: ["String", "float"],
    columnUnits: [null, "degree_C"],
  };
  const profile = blockerFor("Profile", noDepth);
  assert.equal(profile.code, PLOT_BLOCKED.NO_SHARED_AXIS);
  assert.equal(profile.wanted, "vertical");
  assert.equal(profile.cdmDataType, "Profile");

  const noTime = {
    columnNames: ["depth", "temperature"],
    columnTypes: ["float", "float"],
    columnUnits: ["m", "degree_C"],
  };
  assert.equal(blockerFor("TimeSeries", noTime).wanted, "time");
  assert.equal(blockerFor("Trajectory", noTime).wanted, "track");
});

test("the columns the record DOES have are reported, to say what to fix", () => {
  const noDepth = {
    columnNames: ["station", "temperature"],
    columnTypes: ["String", "float"],
    columnUnits: [null, "degree_C"],
  };
  assert.deepEqual(blockerFor("Profile", noDepth).columns, [
    "station",
    "temperature",
  ]);
});

test("an axis but nothing to draw against it blames the measurements", () => {
  // Order matters: the shared axis resolves first, so a record with a depth
  // column and no measurement must not be reported as missing an axis.
  const idsOnly = {
    columnNames: ["depth", "station_id", "temperature_qc"],
    columnTypes: ["float", "String", "byte"],
    columnUnits: ["m", null, null],
  };
  const blocker = blockerFor("Profile", idsOnly);
  assert.equal(blocker.code, PLOT_BLOCKED.NO_MEASUREMENTS);
  assert.deepEqual(blocker.columns, ["depth", "station_id", "temperature_qc"]);
});

test("the colour dimension offers the shared axis's columns, time included", () => {
  const candidates = colorCandidatesFor(
    variablesFrom(VIKING, VIKING_DATASET),
  ).map((variable) => variable.columnName);
  assert.ok(candidates.includes("time"));
  assert.ok(candidates.includes("depth"));
  assert.ok(candidates.includes("TE90_01"));
});

test("a time column that is also the profile id is still offered as the colour dimension", () => {
  const dataset = {
    ...VIKING_DATASET,
    cdm_data_type: "Profile",
    profile_id_variable: "time",
  };
  const variables = variablesFrom(VIKING, dataset);
  const candidates = colorCandidatesFor(variables).map(
    (variable) => variable.columnName,
  );
  assert.ok(candidates.includes("time"));
  // It still names the record.
  assert.ok(facetPlanFor(dataset, variables).titleColumns.includes("time"));
});

test("a column no ramp can order is never offered as the colour dimension", () => {
  const candidates = colorCandidatesFor(
    variablesFrom(VIKING, VIKING_DATASET),
  ).map((variable) => variable.columnName);
  // Strings both, and station_id is an id besides.
  assert.ok(!candidates.includes("station_id"));
  assert.ok(!candidates.includes("profile"));
});

// ismerOsl002BathymetricProfilsPointeDesMonts, as ERDDAP publishes it: a
// transect whose measured quantity is the sea floor's depth and whose abscissa
// is the distance along it. Every numeric column here declares something that
// once read as a coordinate, which left the record with no panel at all.
const BATHYMETRY = {
  columnNames: [
    "profilID",
    "transectID",
    "time",
    "longitude",
    "latitude",
    "distance",
    "sea_floor_depth",
  ],
  columnTypes: [
    "String",
    "String",
    "String",
    "float",
    "float",
    "float",
    "float",
  ],
  columnUnits: [
    "unitless",
    "unitless",
    "UTC",
    "degrees_east",
    "degrees_north",
    "m",
    "m",
  ],
  columnMeta: [
    { name: "profilID", cf_role: "profile_id", ioos_category: "Identifier" },
    {
      name: "transectID",
      cf_role: "trajectory_id",
      ioos_category: "Identifier",
    },
    { name: "time", axis: "T", standard_name: "time", ioos_category: "Time" },
    {
      name: "longitude",
      axis: "X",
      standard_name: "longitude",
      ioos_category: "Location",
    },
    {
      name: "latitude",
      axis: "Y",
      standard_name: "latitude",
      ioos_category: "Location",
    },
    { name: "distance", long_name: "Distance", ioos_category: "Location" },
    {
      name: "sea_floor_depth",
      axis: "Z",
      standard_name: "sea_floor_depth_below_sea_surface",
      ioos_category: "Bathymetry",
    },
  ],
};
const BATHYMETRY_DATASET = {
  cdm_data_type: "TrajectoryProfile",
  profile_id_variable: "profilID",
  trajectory_id_variable: "transectID",
  first_eov_column: "sea_floor_depth",
};

test("a bathymetric transect is drawn rather than refused", () => {
  const variables = variablesFrom(BATHYMETRY, BATHYMETRY_DATASET);
  const plan = facetPlanFor(BATHYMETRY_DATASET, variables, []);
  assert.ok(plan, "the transect used to be blocked as noMeasurements");
  // A section like any track of profiles: the bottom's depth against time,
  // shaded by the distance run.
  assert.equal(plan.orientation, ROWS);
  assert.equal(plan.sharedAxis, "time");
  assert.deepEqual(plan.panelDefaults, ["sea_floor_depth"]);
  assert.deepEqual(plan.colorDefaults, ["distance"]);
});

test("panelCandidatesFor offers the measurements first, then every other column", () => {
  const variables = variablesFrom(VIKING, VIKING_DATASET);
  assert.deepEqual(
    panelCandidatesFor(variables, "TE90_01", VIKING_DATASET).map(
      (v) => v.columnName,
    ),
    [
      "CNDC_01",
      "PRES_01",
      "PSAL_01",
      "FLOR_01",
      "DOXY_01",
      "time",
      "obs_lat",
      "obs_lon",
      "latitude",
      "longitude",
      "depth",
      "station_id",
      "profile",
    ],
  );
});

test("a record with no measurement left still offers every other column", () => {
  // With distance as the shared axis the transect has no measurement left; the
  // picker is never the dead end it once was.
  const variables = variablesFrom(BATHYMETRY, BATHYMETRY_DATASET);
  assert.deepEqual(
    panelCandidatesFor(variables, "distance", BATHYMETRY_DATASET).map(
      (v) => v.columnName,
    ),
    [
      "time",
      "longitude",
      "latitude",
      "sea_floor_depth",
      "profilID",
      "transectID",
    ],
  );
});

// VIKING's rows with every value but the named columns' blanked out.
const vikingWithDataIn = (dataset, columnNames) =>
  withDataPresence(variablesFrom(VIKING, dataset), [
    Object.fromEntries(
      VIKING.columnNames.map((columnName) => [
        columnName,
        columnNames.includes(columnName) ? 1 : null,
      ]),
    ),
  ]);

test("an empty first_eov_column gives way to a measurement that has data", () => {
  const dataset = { ...VIKING_DATASET, cdm_data_type: "Profile" };
  const variables = vikingWithDataIn(dataset, ["depth", "PSAL_01"]);
  assert.deepEqual(facetPlanFor(dataset, variables).panelDefaults, ["PSAL_01"]);
});

test("without a usable first_eov_column, a column mapped to an EOV opens first", () => {
  const dataset = {
    ...VIKING_DATASET,
    cdm_data_type: "Profile",
    first_eov_column: null,
  };
  const table = {
    ...VIKING,
    columnMeta: VIKING.columnMeta.map((meta) =>
      meta && meta.name === "DOXY_01"
        ? { ...meta, eovs: ["subsurfaceOxygen"] }
        : meta,
    ),
  };
  assert.deepEqual(
    facetPlanFor(dataset, variablesFrom(table, dataset)).panelDefaults,
    ["DOXY_01"],
  );
});

test("a record with no data anywhere opens on the usual default", () => {
  const dataset = { ...VIKING_DATASET, cdm_data_type: "Profile" };
  const variables = vikingWithDataIn(dataset, []);
  assert.deepEqual(facetPlanFor(dataset, variables).panelDefaults, ["TE90_01"]);
});

test("Point shares its first measurement that has data", () => {
  const dataset = { ...VIKING_DATASET, cdm_data_type: "Point" };
  const variables = vikingWithDataIn(dataset, ["CNDC_01", "PSAL_01"]);
  const plan = facetPlanFor(dataset, variables);
  assert.equal(plan.sharedAxis, "CNDC_01");
  assert.deepEqual(plan.panelDefaults, ["PSAL_01"]);
});

// Four VIKING rows down a profile through time: depth and time step, the
// `curved` columns bend (each offset, so none repeats another), the `linear` ones rise in step, the rest hold still.
const vikingRows = ({ curved = [], linear = [] }) =>
  [0, 1, 2, 3].map((step) =>
    Object.fromEntries(
      VIKING.columnNames.map((columnName) => [
        columnName,
        columnName === "time"
          ? `2020-01-0${step + 1}T00:00:00Z`
          : columnName === "depth"
            ? step
            : curved.includes(columnName)
              ? step * step + curved.indexOf(columnName)
              : linear.includes(columnName)
                ? 2 * step + 1
                : 7,
      ]),
    ),
  );
const defaultsFor = (cdm_data_type, columns) => {
  const dataset = { ...VIKING_DATASET, cdm_data_type };
  const rows = vikingRows(columns);
  const variables = withDataPresence(variablesFrom(VIKING, dataset), rows);
  const plan = facetPlanFor(dataset, variables, rows);
  return plan.colorDefaults.length ? plan.colorDefaults : plan.panelDefaults;
};

test("profiles and timeseries open on up to three varying measurements, the EOV first", () => {
  ["Profile", "TimeSeriesProfile", "TrajectoryProfile", "TimeSeries"].forEach(
    (cdm_data_type) => {
      assert.deepEqual(
        defaultsFor(cdm_data_type, {
          curved: ["CNDC_01", "PSAL_01", "DOXY_01", "TE90_01"],
        }),
        ["TE90_01", "CNDC_01", "PSAL_01"],
        cdm_data_type,
      );
    },
  );
});

test("a constant measurement is left out of the default panels", () => {
  assert.deepEqual(
    defaultsFor("TimeSeries", { curved: ["PSAL_01", "DOXY_01"] }),
    ["PSAL_01", "DOXY_01"],
  );
});

test("pressure and straight lines are left out of the default panels", () => {
  assert.deepEqual(
    defaultsFor("Profile", {
      curved: ["PRES_01", "PSAL_01"],
      linear: ["TE90_01", "CNDC_01"],
    }),
    ["PSAL_01"],
  );
});

test("columns repeating another's values open once", () => {
  const dataset = { ...VIKING_DATASET, cdm_data_type: "Profile" };
  const rows = vikingRows({ curved: ["TE90_01", "CNDC_01", "PSAL_01"] }).map(
    (row) => ({ ...row, CNDC_01: row.TE90_01 }),
  );
  const variables = withDataPresence(variablesFrom(VIKING, dataset), rows);
  assert.deepEqual(facetPlanFor(dataset, variables, rows).panelDefaults, [
    "TE90_01",
    "PSAL_01",
  ]);
});

test("a second column of a picked standard_name is left out of the default panels", () => {
  const table = {
    ...VIKING,
    columnMeta: VIKING.columnMeta.map((meta) =>
      meta.name === "CNDC_01"
        ? { ...meta, standard_name: "sea_water_temperature" }
        : meta,
    ),
  };
  const dataset = { ...VIKING_DATASET, cdm_data_type: "Profile" };
  const rows = vikingRows({
    curved: ["TE90_01", "CNDC_01", "PSAL_01", "DOXY_01"],
  });
  const variables = withDataPresence(variablesFrom(table, dataset), rows);
  assert.deepEqual(facetPlanFor(dataset, variables, rows).panelDefaults, [
    "TE90_01",
    "PSAL_01",
    "DOXY_01",
  ]);
});

test("with no measurement varying, the usual single default stays", () => {
  assert.deepEqual(defaultsFor("Profile", {}), ["TE90_01"]);
});

test("a trajectory at the surface still opens on a single panel", () => {
  const dataset = { ...VIKING_DATASET, cdm_data_type: "Trajectory" };
  const rows = vikingRows({ curved: ["CNDC_01", "PSAL_01"] }).map((row) => ({
    ...row,
    depth: 0,
  }));
  const variables = withDataPresence(variablesFrom(VIKING, dataset), rows);
  assert.equal(facetPlanFor(dataset, variables, rows).panelDefaults.length, 1);
});

test("without an EOV, weather columns give way to the ocean ones", () => {
  const dataset = {
    ...VIKING_DATASET,
    cdm_data_type: "TimeSeriesProfile",
    first_eov_column: null,
  };
  const table = {
    ...VIKING,
    columnMeta: VIKING.columnMeta.map((meta) =>
      meta && meta.name === "TE90_01"
        ? { ...meta, standard_name: "wind_speed", long_name: "Wind Spd Avg" }
        : meta,
    ),
  };
  const [first] = facetPlanFor(
    dataset,
    variablesFrom(table, dataset),
  ).panelDefaults;
  assert.notEqual(first, "TE90_01");
});

test("colour repeats follow the axes drawn, then the cdm_data_type", () => {
  const time = { columnName: "time", standardName: "time" };
  const track = { columnName: POSITION_INDEX_COLUMN };
  const depth = { columnName: "depth", standardName: "depth" };
  const temperature = { columnName: "TEMP" };
  const salinity = { columnName: "PSAL" };
  const across = { colorRows: false };
  const down = { colorRows: true };

  assert.equal(colorRowsFor(across, [time], [depth]), true);
  assert.equal(colorRowsFor(across, [track], [temperature]), true);
  assert.equal(colorRowsFor(down, [temperature], [depth]), false);
  assert.equal(colorRowsFor(down, [temperature], [salinity]), true);
  assert.equal(colorRowsFor(across, [temperature], [salinity]), false);
});
