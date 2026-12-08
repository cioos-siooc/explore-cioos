const swaggerJSDoc = require("swagger-jsdoc");

const { SEARCH_SCOPES } = require("./utils/dbFilter");
const { METRICS } = require("./utils/hexMetric");
const {
  ALL_PROFILE_TYPES,
  ALL_TRAJECTORY_TYPES,
} = require("./utils/dataTypes");

const text = { type: "string" };
const flag = { type: "string", enum: ["true", "false"] };
const matchMode = { type: "string", enum: ["any", "all"], default: "any" };

const param = (schema, description) => ({ in: "query", schema, description });

// The shared filters every routePipeline() route accepts
// (filterValidators/shapeValidators in utils/routePipeline.js).
const filterParameters = {
  timeMin: param(
    { type: "string", format: "date-time" },
    "ISO 8601. Keeps features observed at or after this time.",
  ),
  timeMax: param(
    { type: "string", format: "date-time" },
    "ISO 8601. Keeps features observed at or before this time.",
  ),
  depthMin: param(
    { type: "integer" },
    "Metres, positive down. Keeps features reaching at least this depth.",
  ),
  depthMax: param(
    { type: "integer" },
    "Metres, positive down. Keeps features starting above this depth.",
  ),
  eovs: param(
    text,
    "Comma-separated Essential Ocean Variables, as GET /oceanVariables names them (e.g. subSurfaceTemperature,oxygen).",
  ),
  excludeEovs: param(text, "Comma-separated EOVs to leave out."),
  eovsMatch: param(
    matchMode,
    "any: a dataset with one of the eovs; all: with every one.",
  ),
  organizations: param(
    text,
    "Comma-separated organization pks from GET /organizations.",
  ),
  excludeOrganizations: param(
    text,
    "Comma-separated organization pks to leave out.",
  ),
  organizationsMatch: param(matchMode),
  datasetPKs: param(
    text,
    "Comma-separated dataset pks (the pk of a /pointQuery row).",
  ),
  excludeDatasetPKs: param(text, "Comma-separated dataset pks to leave out."),
  pointPKs: param(text, "Comma-separated map feature pks."),
  search: param(
    { type: "string", maxLength: 200 },
    "Full-text search over dataset titles, or more with searchIn=all.",
  ),
  searchIn: param(
    { type: "string", enum: SEARCH_SCOPES, default: "titles" },
    "titles: title only; all: also abstract, keywords and variables.",
  ),
  scientificNames: param(
    text,
    "Comma-separated taxa from GET /scientificNames; each includes its descendants. OBIS occurrence data only.",
  ),
  excludeScientificNames: param(text, "Comma-separated taxa to leave out."),
  scientificNamesMatch: param(matchMode),
  platforms: param(text, "Comma-separated platform names from GET /platforms."),
  excludePlatforms: param(text, "Comma-separated platform names to leave out."),
  erddapServers: param(
    text,
    "Comma-separated ERDDAP server URLs from GET /erddapServers.",
  ),
  excludeErddapServers: param(
    text,
    "Comma-separated ERDDAP server URLs to leave out.",
  ),
  obisNodes: param(
    text,
    "Comma-separated OBIS node names from GET /obisNodes.",
  ),
  excludeObisNodes: param(
    text,
    "Comma-separated OBIS node names to leave out.",
  ),
  obisCatalogues: param(
    text,
    "Comma-separated catalogue names from GET /catalogues (a portal's or source's name); keeps OBIS records catalogued by them.",
  ),
  excludeObisCatalogues: param(
    text,
    "Comma-separated catalogue names whose OBIS records to leave out.",
  ),
  includeObis: param(
    flag,
    "false leaves out OBIS species-occurrence data. Default true.",
  ),
  includeTrajectory: param(
    flag,
    "false leaves out trajectory datasets (gliders, ships, drifters).",
  ),
  realtimeOnly: param(
    flag,
    "true keeps only datasets still receiving recent data.",
  ),
  metric: param({ type: "string", enum: METRICS }),
  profileTypes: param(
    text,
    `Comma-separated subset of ${ALL_PROFILE_TYPES.join(", ")}; empty means none.`,
  ),
  trajectoryTypes: param(
    text,
    `Comma-separated subset of ${ALL_TRAJECTORY_TYPES.join(", ")}; empty means none.`,
  ),
  latMin: param(
    { type: "number", minimum: -90, maximum: 90 },
    "Bounding box, WGS84: give latMin, latMax, lonMin and lonMax together.",
  ),
  latMax: param({ type: "number", minimum: -90, maximum: 90 }),
  lonMin: param({ type: "number", minimum: -360, maximum: 360 }),
  lonMax: param({ type: "number", minimum: -360, maximum: 360 }),
  polygon: param(
    text,
    "JSON ring of [lon,lat] pairs, e.g. [[-64,44],[-63,44],[-63,45],[-64,44]]. Use instead of the bounding box.",
  ),
};

const options = {
  definition: {
    openapi: "3.0.1",
    info: {
      title: "CIOOS Data Explorer API",
      version: "1.0.0",
      description:
        "API documentation for Data Explorer endpoints. All endpoints are served under the /api prefix.",
    },
    servers: [
      {
        // compose derives PUBLIC_BASE_URL from the public URL chain; the
        // fallback is for running web-api outside compose.
        url: process.env.PUBLIC_BASE_URL || "http://localhost:8098/api",
        description: "This deployment",
      },
    ],
    components: {
      parameters: Object.fromEntries(
        Object.entries(filterParameters).map(([name, parameter]) => [
          name,
          { name, ...parameter },
        ]),
      ),
    },
  },
  apis: ["./routes/*.js"],
};

module.exports = swaggerJSDoc(options);
