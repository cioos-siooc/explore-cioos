const express = require("express");

const router = express.Router();
const { getShapeQuery, getDatasetPksInShape } = require("../utils/shapeQuery");
const { pipeline } = require("../utils/routePipeline");

/**
 * @swagger
 * /pointQuery:
 *   get:
 *     summary: Search datasets
 *     tags: [Query]
 *     description: >
 *       The main search: datasets with at least one feature matching every
 *       filter. CDE is a discovery index: /download/links turns the same
 *       filters into a link to each dataset's data on its source. See
 *       /llms.txt for the full workflow.
 *     parameters:
 *       - $ref: '#/components/parameters/timeMin'
 *       - $ref: '#/components/parameters/timeMax'
 *       - $ref: '#/components/parameters/depthMin'
 *       - $ref: '#/components/parameters/depthMax'
 *       - $ref: '#/components/parameters/eovs'
 *       - $ref: '#/components/parameters/excludeEovs'
 *       - $ref: '#/components/parameters/eovsMatch'
 *       - $ref: '#/components/parameters/organizations'
 *       - $ref: '#/components/parameters/excludeOrganizations'
 *       - $ref: '#/components/parameters/organizationsMatch'
 *       - $ref: '#/components/parameters/datasetPKs'
 *       - $ref: '#/components/parameters/excludeDatasetPKs'
 *       - $ref: '#/components/parameters/pointPKs'
 *       - $ref: '#/components/parameters/search'
 *       - $ref: '#/components/parameters/searchIn'
 *       - $ref: '#/components/parameters/scientificNames'
 *       - $ref: '#/components/parameters/excludeScientificNames'
 *       - $ref: '#/components/parameters/scientificNamesMatch'
 *       - $ref: '#/components/parameters/platforms'
 *       - $ref: '#/components/parameters/excludePlatforms'
 *       - $ref: '#/components/parameters/erddapServers'
 *       - $ref: '#/components/parameters/excludeErddapServers'
 *       - $ref: '#/components/parameters/obisNodes'
 *       - $ref: '#/components/parameters/excludeObisNodes'
 *       - $ref: '#/components/parameters/obisCatalogues'
 *       - $ref: '#/components/parameters/excludeObisCatalogues'
 *       - $ref: '#/components/parameters/includeObis'
 *       - $ref: '#/components/parameters/includeTrajectory'
 *       - $ref: '#/components/parameters/realtimeOnly'
 *       - $ref: '#/components/parameters/metric'
 *       - $ref: '#/components/parameters/profileTypes'
 *       - $ref: '#/components/parameters/trajectoryTypes'
 *       - $ref: '#/components/parameters/latMin'
 *       - $ref: '#/components/parameters/latMax'
 *       - $ref: '#/components/parameters/lonMin'
 *       - $ref: '#/components/parameters/lonMax'
 *       - $ref: '#/components/parameters/polygon'
 *     responses:
 *       200:
 *         description: One row per matching dataset.
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   pk: { type: integer, description: "CDE dataset pk, for datasetPKs and /datasets/* lookups." }
 *                   dataset_id: { type: string, description: "The dataset's id on its source server." }
 *                   title: { type: string }
 *                   source_type: { type: string, nullable: true, description: "obis, or null for ERDDAP." }
 *                   cdm_data_type: { type: string, description: "ERDDAP feature type, e.g. Profile, TimeSeries, Trajectory, Grid." }
 *                   eovs: { type: array, items: { type: string } }
 *                   platform: { type: string }
 *                   erddap_server_url: { type: string, description: "Source ERDDAP base URL; tabledap data is at {erddap_server_url}/tabledap/{dataset_id}.csv" }
 *                   erddap_url: { type: string, description: "Human landing page on the source." }
 *                   ckan_url: { type: string, description: "CIOOS catalogue record: full metadata, with JSON-LD." }
 *                   archive_url: { type: string, nullable: true, description: "OBIS Darwin Core Archive." }
 *                   has_depth: { type: boolean, description: "Whether the ERDDAP dataset has a depth variable to constrain on." }
 *                   is_realtime: { type: boolean }
 */
router.get("/", ...pipeline(), async (req, res) => {
  res.send(await getShapeQuery(req.query, false, false));
});

/**
 * @swagger
 * /pointQuery/inView:
 *   get:
 *     summary: Datasets with a matched feature inside a rectangle
 *     tags: [Query]
 *     description: >
 *       Takes the same filters and shape as /pointQuery and returns only the
 *       pks of the datasets that have a feature matching them. The frontend
 *       sends the map viewport as latMin/latMax/lonMin/lonMax to decide which
 *       datasets are in view — a dataset's bbox overlapping the view is not
 *       enough for one spread across a whole ocean.
 *     parameters:
 *       - $ref: '#/components/parameters/timeMin'
 *       - $ref: '#/components/parameters/timeMax'
 *       - $ref: '#/components/parameters/depthMin'
 *       - $ref: '#/components/parameters/depthMax'
 *       - $ref: '#/components/parameters/eovs'
 *       - $ref: '#/components/parameters/excludeEovs'
 *       - $ref: '#/components/parameters/eovsMatch'
 *       - $ref: '#/components/parameters/organizations'
 *       - $ref: '#/components/parameters/excludeOrganizations'
 *       - $ref: '#/components/parameters/organizationsMatch'
 *       - $ref: '#/components/parameters/datasetPKs'
 *       - $ref: '#/components/parameters/excludeDatasetPKs'
 *       - $ref: '#/components/parameters/pointPKs'
 *       - $ref: '#/components/parameters/search'
 *       - $ref: '#/components/parameters/searchIn'
 *       - $ref: '#/components/parameters/scientificNames'
 *       - $ref: '#/components/parameters/excludeScientificNames'
 *       - $ref: '#/components/parameters/scientificNamesMatch'
 *       - $ref: '#/components/parameters/platforms'
 *       - $ref: '#/components/parameters/excludePlatforms'
 *       - $ref: '#/components/parameters/erddapServers'
 *       - $ref: '#/components/parameters/excludeErddapServers'
 *       - $ref: '#/components/parameters/obisNodes'
 *       - $ref: '#/components/parameters/excludeObisNodes'
 *       - $ref: '#/components/parameters/obisCatalogues'
 *       - $ref: '#/components/parameters/excludeObisCatalogues'
 *       - $ref: '#/components/parameters/includeObis'
 *       - $ref: '#/components/parameters/includeTrajectory'
 *       - $ref: '#/components/parameters/realtimeOnly'
 *       - $ref: '#/components/parameters/metric'
 *       - $ref: '#/components/parameters/profileTypes'
 *       - $ref: '#/components/parameters/trajectoryTypes'
 *       - $ref: '#/components/parameters/latMin'
 *       - $ref: '#/components/parameters/latMax'
 *       - $ref: '#/components/parameters/lonMin'
 *       - $ref: '#/components/parameters/lonMax'
 *       - $ref: '#/components/parameters/polygon'
 *     responses:
 *       200:
 *         description: Array of dataset pks.
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items: { type: integer }
 */
router.get("/inView", ...pipeline(), async (req, res) => {
  res.send(await getDatasetPksInShape(req.query));
});
module.exports = router;
