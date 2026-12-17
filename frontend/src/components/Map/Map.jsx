import * as React from "react";
import { Map as MaplibreMap, Marker, Popup, setWorkerUrl } from "maplibre-gl";
import { createRoot } from "react-dom/client";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import MapboxDraw from "@mapbox/mapbox-gl-draw";
import "@mapbox/mapbox-gl-draw/dist/mapbox-gl-draw.css";
import {
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";

import debounce from "lodash-es/debounce";
import { useTranslation } from "react-i18next";
import "./styles.css";

import { server } from "../../config";
import reportError from "../../state/reportError.js";
import fetchJson from "../../state/fetchJson.js";
import {
  AREA_CAMERA,
  boundsFromGeoJson,
  generateColorStops,
  getCurrentRangeLevel,
  mapCoverPadding,
  rangesEqual,
  revealOffset,
  zoomToDatasetCamera,
} from "../../utilities";
import {
  buildWmsGetMapUrl,
  clampBoundsForWms,
  intersectBoundsWithPolygonBbox,
  warpEquirectToMercator,
} from "../../wmsUtilities";
import {
  colorScale,
  defaultBathymetryPalette,
  defaultMapBounds,
} from "../config";
import DepthProbe from "./DepthProbe.jsx";
import useMapDataLoading from "./useMapDataLoading.js";
import {
  TRAJECTORY_TYPE_KEYS,
  anyTrajectoryLayerOn,
} from "../../state/dataLayers.js";
import {
  buildBasemapStyle,
  getLabelTextField,
  POLAR_CAPS_LAYER_ID,
  LABEL_LAYER_IDS,
  nonnaColorRamp,
} from "./basemapStyle.js";
import {
  buildTileSuffix,
  filterTimeWindow,
  tracksTimeWindow,
} from "./tileQuery.js";
import { idsOutsideDataset, loadTurfUnion } from "./hitTest.js";
import { onSettledMove, panRange, viewportRanges } from "./viewport.js";
import { toRampStops } from "./hexRamp.js";
import { focusedPointFeatures } from "./focusedPoints.js";
import { selectedTrackFeatures } from "./selectedTrack.js";
import {
  selectionHighlightFilter,
  selectionLayerFilter,
} from "./selectionFilter.js";
import { createTileRetry } from "./tileRetry.js";
import { drawControlOptions } from "./drawControl.js";
import { installClick } from "./mapClick.js";
import { installHover } from "./mapHover.js";
import {
  BASEMAP_SOURCE_IDS,
  DATA_SOURCE_IDS,
  HEX_LAYER_IDS,
  HEX_MAX_ZOOM,
  HEX_SOURCE_IDS,
  POINT_LAYER_IDS,
  SELECTION_FILTERED_LAYERS,
  addDataLayers,
  applyStyle,
  bathymetryLayerIds,
  emptyFeatureCollection,
  focusTargets,
  griddapLayerIds,
  observationLayerIds,
  rampStyle,
  observationOpacityStyle,
  trackFocusStyle,
  trackOpacityStyle,
  trackLayerIds,
  visibilityStyle,
} from "./mapLayers.js";

// maplibre 6 can't find its worker from inside a bundle.
setWorkerUrl(maplibreWorkerUrl);

const MAP_VIEW_DEBOUNCE_MS = 250;

// direct_select fires draw.update on every drag tick, and setPolygon feeds
// the /pointQuery fetch.
const DRAW_UPDATE_DEBOUNCE_MS = 300;
// setTiles keeps the previous filters' tiles painted until each is replaced,
// seconds on a cold query, so those layers are dimmed meanwhile. Opacity is
// zoom-only, so the swap costs no worker relayout.
const DATA_STALE_OPACITY = 0.25;
const STALE_GROUPS = {
  observations: { sources: HEX_SOURCE_IDS, style: observationOpacityStyle },
  tracks: { sources: ["tracks"], style: trackOpacityStyle },
};
// The round trip is exact to float noise for a point really on the surface,
// off by tens of pixels for one that isn't (see viewportQueryIsReliable).
const SURFACE_ROUND_TRIP_TOLERANCE_PX = 1;

// A share link routinely resolves before the style adds a source, and nothing
// else re-runs the effect, so `fn` waits for the load. Registered from an
// effect, so it runs after the mount's handler that adds the sources.
function whenSource(map, sourceId, fn) {
  if (map.getSource(sourceId)) {
    fn(map.getSource(sourceId));
    return () => {};
  }
  const retry = () => fn(map.getSource(sourceId));
  map.once("style.load", retry);
  // Evented.off clears once-listeners too.
  return () => map.off("style.load", retry);
}

const boundsOfFeatures = (features) =>
  boundsFromGeoJson({
    coordinates: features.map((feature) => feature.geometry.coordinates),
  });

// Effects that drive the map run their body as an effect event: the helpers
// they call are rebuilt on every render (the map re-renders on every move),
// and listing them as deps would re-issue map commands continuously.
export default function CreateMap({
  mapQueryString,
  polygon,
  setPolygon,
  setLoading,
  setLoadingLayers = () => {},
  // Read once, when the map is created.
  initialView,
  setMapView,
  // null for a click on empty water. See handleMapClick.
  onFeatureQuery = () => {},
  // Handed back so the map can outline the region the open card describes.
  featureQuery,
  // Read at mount only.
  sharedFeatureQueryAt,
  // One marker, one dataset, nothing else under the cursor. highlightQuery is
  // a minimal featureQuery so the caller can still pin the dataset. See
  // handleMapClick.
  onMarkerClick = () => {},
  // One track and nothing else under the cursor. See handleMapClick.
  onTrackClick = () => {},
  // Every click while the depth tool is on, instead of anything else it hits.
  onDepthQuery = () => {},
  // Its answer, labelled at the clicked point.
  depthReading,
  depthToolActive = false,
  // Escape, the usual way out of a map tool.
  onDepthToolExit = () => {},
  rangeLevels,
  coverageRangeLevels,
  // undefined when there is nothing to measure and the global tier takes over.
  onViewportHexRange = () => {},
  onViewportPointRange = () => {},
  hoveredDataset,
  setHoveredDataset,
  inspectDataset,
  tracksMode,
  scrubTime,
  trailingDays,
  selectedTrajectory,
  mappedRecord,
  dataLayers,
  griddapCoverage,
  // Every matching grid's box, drawn or not: a click lists the grids over it.
  griddapExtents,
  dataLayersVisible = true,
  bathymetryVisible = true,
  bathymetryPalette = defaultBathymetryPalette,
  activeWmsOverlay,
  projection = "mercator",
  zoomTarget,
  drawRequest,
  // (failed: boolean): whether any data tile is a hole the retries gave up on.
  onTilesFailed = () => {},
  tileRetryRequest,
  featureQueryRequest,
  onMapReady = () => {},
  // See reportFirstPaint.
  onFirstPaint = () => {},
}) {
  const { t, i18n } = useTranslation();

  // The props as of the last commit, for map handlers registered once and for
  // helpers called from them. Written in a layout effect so a render React
  // throws away never leaks in; it runs before every effect and map event.
  // Includes t: useTranslation's is fixed to the language it rendered in.
  const latest = useRef(null);
  const mapContainer = useRef(null);
  const map = useRef(null);
  const creatingPolygon = useRef(false);

  const [draw] = useState(() => new MapboxDraw(drawControlOptions));
  // refreshTiles is the one public call that reloads an errored tile.
  const [tileRetry] = useState(() => {
    const retry = createTileRetry({
      refresh: (sourceId, tile) => {
        if (map.current?.getSource(sourceId)) {
          map.current.refreshTiles(sourceId, [tile]);
        }
      },
      // The basemap's holes are its own; only data holes would pass for
      // "nothing here".
      onChange: () =>
        latest.current.onTilesFailed(retry.hasExhausted(DATA_SOURCE_IDS)),
    });
    return retry;
  });
  const drawPolygon = useRef(draw);
  const layersLoaded = useRef(false);
  const colorStops = useRef([]);
  const coverageColorStops = useRef([]);
  // A ref, not state: a re-render isn't what it should cause; the legend hears
  // via onViewportHexRange.
  const viewportHexRange = useRef(undefined);
  const viewportPointRange = useRef(undefined);
  // Bumped when a count stops meaning what it meant (new filters or geometry);
  // part of the ramp key.
  const rampQueryEpoch = useRef(0);
  // See revealData.
  const dataRevealed = useRef(false);
  // See markDataStale.
  const staleData = useRef({ observations: false, tracks: false });
  const firstPaintReported = useRef(false);
  // Mirrors firstPaintReported purely to reach the DOM; the ref stays the guard
  // because reportFirstPaint reads it synchronously.
  const [firstPainted, setFirstPainted] = useState(false);
  // The mount effect's pushMapView, so reportFirstPaint can seed the in-view
  // bounds the moment the map is handed over.
  const pushMapViewRef = useRef(null);
  const pointRadiusRange = useRef(null);
  // A ref because zoomend/sourcedata/idle handlers need the current value.
  const focusedDatasetPk = useRef(undefined);
  // Makes re-applying an unchanged focus free (see hoverHighlightPoints).
  const appliedFocus = useRef("");
  // Reset when the track layers are (re)created.
  const trackFocusApplied = useRef(undefined);
  // Only an open page scales the ramp; a hover leaves it alone.
  const rampFocusPk = useRef(undefined);
  // undefined: nothing measured for the current key, so the next idle measures.
  const rampMeasuredFor = useRef(undefined);
  // Set by 'moveend', spent by the next settled measurement.
  const panSettlePending = useRef(false);
  const rawTrackRef = useRef(null);
  // So a redraw from a filter change doesn't re-frame it.
  const framedTrackRef = useRef(null);

  // Drops the TimeSelector's timeMin/timeMax: the scrub window must not fight
  // the date-range filter.
  function buildTracksTileUrl(queryString, scrub, trailing) {
    const params = new URLSearchParams(queryString);
    params.delete("timeMin");
    params.delete("timeMax");
    const { timeMin, timeMax } = tracksTimeWindow(scrub, trailing);
    params.set("timeMin", timeMin);
    params.set("timeMax", timeMax);
    const layers = latest.current.dataLayers;
    if (layers) {
      const enabled = TRAJECTORY_TYPE_KEYS.filter(([key]) => layers[key]).map(
        ([, type]) => type,
      );
      if (enabled.length < TRAJECTORY_TYPE_KEYS.length) {
        params.set("trajectoryTypes", enabled.join(","));
      }
    }
    return `${server}/tiles/tracks/{z}/{x}/{y}.mvt?${params.toString()}`;
  }

  // Guarded on the source, NOT map.loaded(): loaded() is false whenever any
  // tile is in flight, which on heavy coverage/track tiles silently dropped
  // filter changes. setTiles works fine while other tiles load, and clears the
  // source's tile cache.
  function reloadHexTiles() {
    if (!map.current?.getSource("cde-tiles")) return false;
    invalidateHexRamp();
    const { tileQuery, cellTileQuery } = tileUrls(
      latest.current.mapQueryString,
    );
    HEX_SOURCE_IDS.forEach((id) => tileRetry.reset(id));
    map.current.getSource("cde-tiles").setTiles([tileQuery]);
    map.current.getSource("cde-cells").setTiles([cellTileQuery]);
    markDataStale("observations");
    return true;
  }

  function tracksShown() {
    const { tracksMode, dataLayers } = latest.current;
    return tracksMode && anyTrajectoryLayerOn(dataLayers);
  }

  // Hidden tracks are left alone; whatever shows them refetches.
  function reloadTrackTiles() {
    const { mapQueryString, scrubTime, trailingDays } = latest.current;
    if (!tracksShown()) return;
    if (!map.current?.getSource("tracks")) return;
    tileRetry.reset("tracks");
    map.current
      .getSource("tracks")
      .setTiles([buildTracksTileUrl(mapQueryString, scrubTime, trailingDays)]);
  }

  // The ONLY thing that hides the tracks: the "Hexes & points" picker owns
  // observationLayerIds alone. Which track types draw is decided server-side
  // (buildTileSuffix).
  function applyLayerVisibility() {
    if (!map.current || !map.current.getLayer("track-lines")) return;
    const trajOn = anyTrajectoryLayerOn(latest.current.dataLayers);
    applyStyle(
      map.current,
      visibilityStyle(
        ["track-lines", "track-heads", "track-heads-fixed"],
        trajOn && latest.current.tracksMode,
      ),
    );
  }

  // Used only until /legend resolves: MapLibre silently drops a layer whose
  // paint function has zero stops. Never seen, since the layers stay at zero
  // opacity until revealData.
  const defaultRangeLevels = {
    zoom0: [1, 100],
    zoom1: [1, 100],
    zoom2: [1, 100],
  };
  const defaultCoverageRangeLevels = { zoom1: [1, 100] };

  // The count-ramp layers (hexes, points and casing) are created at zero
  // opacity and revealed once their colours are final; otherwise a first load
  // paints every feature twice (placeholder then real domain), a full-map
  // flash. The splash is translucent, so this gate is what hides that repaint.
  //
  // Zero opacity rather than 'visibility: none': queryRenderedFeatures skips a
  // hidden layer, and measuring the hexes is what decides the reveal. One-way:
  // later filter changes dim instead (markDataStale).
  function revealData() {
    if (dataRevealed.current || !map.current) return;
    dataRevealed.current = true;
    reportFirstPaint();
    applyStyle(map.current, observationOpacityStyle(1));
  }

  // Before the first reveal the layers are already invisible.
  function markDataStale(group) {
    if (!dataRevealed.current || staleData.current[group]) return;
    staleData.current[group] = true;
    applyStyle(map.current, STALE_GROUPS[group].style(DATA_STALE_OPACITY));
  }

  function settleStaleData() {
    if (!map.current) return;
    Object.entries(STALE_GROUPS).forEach(([group, { sources, style }]) => {
      if (!staleData.current[group]) return;
      const loaded = sources.every(
        (id) => !map.current.getSource(id) || map.current.isSourceLoaded(id),
      );
      if (!loaded) return;
      staleData.current[group] = false;
      applyStyle(map.current, style(1));
    });
  }

  // What the first-paint splash waits on: hexes painted with their final ramp
  // and the basemap drawn. Deliberately not 'idle', which waits for the CHS
  // soundings and can fire before the hex sources were even requested.
  function reportFirstPaint() {
    if (firstPaintReported.current || !map.current) return;
    if (!dataRevealed.current) return;
    // A source the style hasn't added yet is skipped: the hexes can't have been
    // revealed until the style was up.
    const basemapDrawn = BASEMAP_SOURCE_IDS.every(
      (id) => !map.current.getSource(id) || map.current.isSourceLoaded(id),
    );
    if (!basemapDrawn) return;
    firstPaintReported.current = true;
    // data-map-ready lets tests wait on the splash's condition rather than its
    // CSS fade, which screenshot capture disables.
    setFirstPainted(true);
    onFirstPaint();
    pushMapViewRef.current?.();
  }

  // Called with the tiles loaded, so a measured range is final. Without one (an
  // empty result or an off-screen focused dataset) the /legend tier must be in
  // too, or it lands later and double-colours the map.
  function revealDataIfRamped(measuredRange) {
    if (measuredRange === undefined && !latest.current.rangeLevels) return;
    revealData();
  }

  // False while a source is missing: its tiles are still on their way.
  function hexSourcesLoaded() {
    return HEX_SOURCE_IDS.every(
      (id) => map.current.getSource(id) && map.current.isSourceLoaded(id),
    );
  }

  // Own class so the frame-stripping in styles.css is scoped to this popup.
  const [popup] = useState(
    () =>
      new Popup({
        closeButton: false,
        closeOnClick: true,
        className: "mapChipPopup",
        // Clears the largest marker and its click ring, which the chip used
        // to sit on.
        offset: 16,
        maxWidth: "260px",
      }),
  );

  // A dot under the label, so the depth reads as that exact spot's. The label
  // is its own React root: MapLibre owns the popup's DOM.
  const [depthProbe] = useState(() => {
    const dot = document.createElement("span");
    dot.className = "depthProbeDot";
    const content = document.createElement("div");
    return {
      marker: new Marker({ element: dot }),
      label: new Popup({
        closeButton: false,
        closeOnClick: false,
        className: "depthProbePopup",
        anchor: "bottom",
        offset: 12,
        maxWidth: "260px",
      }).setDOMContent(content),
      root: createRoot(content),
    };
  });

  useEffect(() => {
    // Pinned only once a depth is in: not while reading, on land, or where
    // there is no sounding.
    if (
      !map.current ||
      !depthReading ||
      depthReading.pending ||
      depthReading.depth === null ||
      !bathymetryVisible
    ) {
      depthProbe.marker.remove();
      depthProbe.label.remove();
      return;
    }
    depthProbe.root.render(<DepthProbe reading={depthReading} />);
    depthProbe.marker.setLngLat(depthReading.lngLat).addTo(map.current);
    depthProbe.label.setLngLat(depthReading.lngLat).addTo(map.current);
  }, [depthProbe, depthReading, bathymetryVisible]);

  // Deferred: unmounting a root while React is committing this one warns.
  useEffect(
    () => () => setTimeout(() => depthProbe.root.unmount()),
    [depthProbe],
  );

  const repaintRamp = useEffectEvent(() => {
    setColorStops();
  });
  useEffect(() => repaintRamp(), [rangeLevels, coverageRangeLevels]);

  function deleteAllShapes() {
    drawPolygon.current?.deleteAll();
    setPolygon();
  }

  // A place's outline or a pasted area rests as an outline: its many vertices
  // show as handles only once the shape is clicked to edit.
  function showShape(ring) {
    endDrawing();
    drawPolygon.current.add({
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [ring] },
    });
    setPolygon(ring);
  }

  function endDrawing() {
    if (!map.current) return;
    map.current.getCanvas().style.cursor = "unset";
    drawPolygon.current.changeMode("simple_select");
    deleteAllShapes();
  }

  const rampState = () => ({
    stops: colorStops.current,
    coverageStops: coverageColorStops.current,
    radiusRange: pointRadiusRange.current,
  });

  function setColorStops() {
    if (!map.current) return;
    const { rangeLevels, coverageRangeLevels } = latest.current;
    // Placeholder ranges until /legend resolves (see defaultRangeLevels).
    const effectiveRangeLevels = rangeLevels || defaultRangeLevels;
    // Zoomed into a quiet corner, the global maximum comes from elsewhere and
    // every cell in view lands in the ramp's palest decade. One measurement
    // serves both layers, since only one is ever on screen.
    const hexDomain =
      viewportHexRange.current ||
      getCurrentRangeLevel(effectiveRangeLevels, map.current.getZoom());
    colorStops.current = toRampStops(generateColorStops(colorScale, hexDomain));

    // Coverage hexes only render at zoom >= HEX_MAX_ZOOM, always on the hex_1
    // grid.
    const effectiveCoverageRangeLevels =
      coverageRangeLevels || defaultCoverageRangeLevels;
    const coverageDomain =
      viewportHexRange.current || effectiveCoverageRangeLevels.zoom1;
    coverageColorStops.current = toRampStops(
      generateColorStops(colorScale, coverageDomain),
    );

    pointRadiusRange.current =
      viewportPointRange.current ||
      getCurrentRangeLevel(effectiveRangeLevels, HEX_MAX_ZOOM);

    applyStyle(map.current, rampStyle(rampState()));
  }

  // In globe projection, a viewport corner whose ray misses the sphere is
  // snapped to the horizon by unprojectScreenPoint, so queryRenderedFeatures
  // searches a region that isn't the one on screen (about z3 and below) and the
  // ramp domain jumps. A corner that fails the unproject/project round trip is
  // off the surface; mercator never trips it.
  function viewportQueryIsReliable() {
    const canvas = map.current.getCanvas();
    const corners = [
      [0, 0],
      [canvas.clientWidth, 0],
      [0, canvas.clientHeight],
      [canvas.clientWidth, canvas.clientHeight],
    ];
    return corners.every(([x, y]) => {
      const roundTrip = map.current.project(map.current.unproject([x, y]));
      return (
        Math.hypot(roundTrip.x - x, roundTrip.y - y) <=
        SURFACE_ROUND_TRIP_TOLERANCE_PX
      );
    });
  }

  function measureViewport() {
    if (!viewportQueryIsReliable()) return {};
    const layers = [...HEX_LAYER_IDS, ...POINT_LAYER_IDS].filter((id) =>
      map.current.getLayer(id),
    );
    if (!layers.length) return {};
    return viewportRanges(
      map.current.queryRenderedFeatures({ layers }),
      rampFocusPk.current,
    );
  }

  function rampKey() {
    return [
      rampQueryEpoch.current,
      rampFocusPk.current ?? "",
      Math.floor(map.current.getZoom()),
    ].join("|");
  }

  function refreshViewportHexRange() {
    if (!map.current || map.current.isMoving()) return;
    const key = rampKey();
    const pan = rampMeasuredFor.current === key;
    if (pan && !panSettlePending.current) return;
    // Parent tiles stand in during zoom. Measuring them would repaint the
    // whole layer just before the replacement tiles arrive.
    if (!hexSourcesLoaded()) return;
    panSettlePending.current = false;
    const measured = measureViewport();
    const hex = pan
      ? panRange(viewportHexRange.current, measured.hex)
      : measured.hex;
    const point = pan
      ? panRange(viewportPointRange.current, measured.point)
      : measured.point;
    const hexChanged = !rangesEqual(viewportHexRange.current, hex);
    const pointChanged = !rangesEqual(viewportPointRange.current, point);
    if (hexChanged || pointChanged) {
      viewportHexRange.current = hex;
      viewportPointRange.current = point;
      setColorStops();
      if (hexChanged) latest.current.onViewportHexRange(hex);
      if (pointChanged) latest.current.onViewportPointRange(point);
    }
    rampMeasuredFor.current =
      hex !== undefined || (point !== undefined && latest.current.rangeLevels)
        ? key
        : undefined;
    revealDataIfRamped(hex);
  }

  // Invalidated, not dropped: the painted ramp stays until a fresh measurement
  // replaces it, so a filter change is one re-colouring rather than a flash
  // through the catalogue-wide domain.
  function invalidateHexRamp() {
    rampQueryEpoch.current += 1;
  }

  // Whole-layer paint rather than feature-state, so it survives new tiles and
  // only needs re-applying when the focus changes. A selected platform
  // outranks a focused dataset: everything under its track goes grey.
  const trackFocus = () =>
    latest.current.selectedTrajectory ? "selection" : focusedDatasetPk.current;

  function applyTrackFocus() {
    if (!map.current || !map.current.getLayer("track-lines")) return;
    const pk = trackFocus();
    if (trackFocusApplied.current === pk) return;
    trackFocusApplied.current = pk;
    applyStyle(map.current, trackFocusStyle(pk));
  }

  function hoverHighlightPoints(pk) {
    if (!map.current || !layersLoaded.current) return;
    applyTrackFocus();

    // Every loaded tile, not just drawn ones: re-run as each tile loads, this
    // greys it before its first frame. Below z7 profiles are merged into
    // 'hexes'; the geometry type keeps hex and marker pks, which share the
    // source layer, from dimming each other across the z7 hand-off.
    const pointLevel = map.current.getZoom() >= 7;
    const dimmedLayers = [pointLevel ? "points" : "hexes", "coverage-hexes"];
    const sourceFilters = {
      points: ["==", ["geometry-type"], "Point"],
      hexes: ["==", ["geometry-type"], "Polygon"],
    };

    const dimmed = {};
    let focusedPoints = emptyFeatureCollection;
    dimmedLayers.forEach((layerId) => {
      const { source, sourceLayer } = focusTargets[layerId];
      if (!pk || !map.current.getSource(source)) {
        dimmed[layerId] = [];
        return;
      }
      const features = map.current.querySourceFeatures(source, {
        sourceLayer,
        filter: sourceFilters[layerId],
      });
      // promoteId puts pk on the id, which setFeatureState addresses.
      dimmed[layerId] = idsOutsideDataset(features, pk);
      // 'points' sort-key can't depend on feature-state, so focused markers
      // were buried under grey ones; they're redrawn on top from a copy, since
      // a filtered tile layer would relayout the whole source per focus change.
      if (layerId === "points") {
        focusedPoints = focusedPointFeatures(features, pk);
      }
    });

    // Writing state fires sourcedata/idle, which re-run this, so a no-op must
    // stay a no-op or the map spins. The zoom band decides which layer is
    // dimmed.
    const signature = [
      pk,
      pointLevel,
      ...dimmedLayers.map((layerId) => dimmed[layerId].join(",")),
      focusedPoints.features.map((feature) => feature.id).join(","),
    ].join("|");
    if (signature === appliedFocus.current) return;
    appliedFocus.current = signature;

    map.current.getSource("focused-points")?.setData(focusedPoints);

    // Cleared wholesale so it can't drift from the map, on both source layers
    // so the other side of the z7 hand-off keeps no stale state.
    map.current.removeFeatureState(focusTargets.points);
    map.current.removeFeatureState(focusTargets["coverage-hexes"]);

    dimmedLayers.forEach((layerId) =>
      dimmed[layerId].forEach((id) =>
        map.current.setFeatureState(
          { ...focusTargets[layerId], id },
          { dimmed: true },
        ),
      ),
    );
  }

  // Bumped on every overlay change so stale in-flight GetMap loads are dropped.
  const wmsRenderToken = useRef(0);
  // Read by map event handlers and the layer filters.
  // An overlay set before the style loaded hid layers that did not exist yet.
  const revealedWmsPk = useRef();
  function setGriddapHighlight(geometry) {
    const source = map.current?.getSource("griddap-highlight");
    if (!source) return;
    source.setData(
      geometry
        ? { type: "Feature", geometry, properties: {} }
        : emptyFeatureCollection,
    );
  }

  // `frame` asks for the zoom-to-dataset framing whenever any of it is hidden;
  // otherwise pan if it fits beside the panel, zoom out only when none of it is
  // in view.
  function revealBounds(bounds, { frame = false } = {}) {
    if (!map.current || !bounds) return;
    const { width, height } = map.current.getCanvas().getBoundingClientRect();
    const padding = mapCoverPadding(map.current);
    const free = {
      left: padding.left,
      top: padding.top,
      right: width - padding.right,
      bottom: height - padding.bottom,
    };
    const corners = [bounds[0], bounds[1]].map((c) => map.current.project(c));
    const box = {
      left: Math.min(...corners.map((p) => p.x)),
      right: Math.max(...corners.map((p) => p.x)),
      top: Math.min(...corners.map((p) => p.y)),
      bottom: Math.max(...corners.map((p) => p.y)),
    };
    const offset = revealOffset(box, free, 24);
    if (offset && !offset[0] && !offset[1]) return;
    if (frame) {
      map.current.fitBounds(bounds, zoomToDatasetCamera(map.current));
      return;
    }
    if (offset) {
      map.current.panBy(offset);
      return;
    }
    const outOfView =
      box.right < free.left ||
      box.left > free.right ||
      box.bottom < free.top ||
      box.top > free.bottom;
    if (outOfView) {
      map.current.fitBounds(bounds, {
        padding,
        maxZoom: map.current.getZoom(),
      });
    }
  }

  // Guarded on the source: a share link can resolve a click payload before
  // the style has added layers. An open dataset draws its own footprint, so the
  // click's hex or grid box would read as part of it. A clicked marker keeps
  // its ring: a single click opens its dataset straight away, and without the
  // ring the dot is lost among the dataset's own markers while the page still
  // points at it.
  const revealedQueryNonce = useRef();
  useEffect(() => {
    const source = map.current?.getSource("click-highlight");
    if (!source) return;
    const highlight = featureQuery?.highlight;
    source.setData(
      !highlight
        ? emptyFeatureCollection
        : inspectDataset
          ? {
              ...highlight,
              features: highlight.features.filter(
                (feature) => feature.geometry?.type === "Point",
              ),
            }
          : highlight,
    );
    if (!featureQuery?.highlight?.features?.length) return;
    if (revealedQueryNonce.current === featureQuery.nonce) return;
    const bounds = boundsFromGeoJson({
      coordinates: featureQuery.highlight.features.map(
        (f) => f.geometry.coordinates,
      ),
    });
    // A frame later, once the opened card or sidebar is marked. The nonce is
    // spent only when the reveal runs: opening a page re-runs this effect and
    // its cleanup would otherwise cancel the pending reveal.
    const frame = requestAnimationFrame(() => {
      revealedQueryNonce.current = featureQuery.nonce;
      revealBounds(bounds);
    });
    return () => cancelAnimationFrame(frame);
  }, [featureQuery, inspectDataset]);

  // Read from map event handlers, so removeWmsOverlay restores the user's
  // toggle.
  // The style creates these layers visible; 'style.load' applies the switch.

  function setLayersVisibility(layerIds, visible) {
    applyStyle(map.current, visibilityStyle(layerIds, visible));
    // A hidden layer returns nothing from queryRenderedFeatures, so showing one
    // needs a re-measure without the ramp key changing; only the following
    // 'idle' is left to act on it.
    if (visible) rampMeasuredFor.current = undefined;
  }

  // Restoring hands each group back to its owner: the switches for hex/point
  // layers and the depth wash, applyLayerVisibility for the tracks. The depth
  // wash goes too: its colours would read as the overlay's own.
  function setDataLayersVisibility(visible) {
    setLayersVisibility(griddapLayerIds, visible);
    if (!visible) {
      setLayersVisibility(observationLayerIds, false);
      setLayersVisibility(trackLayerIds, false);
      setLayersVisibility(bathymetryLayerIds, false);
      return;
    }
    setLayersVisibility(observationLayerIds, latest.current.dataLayersVisible);
    setLayersVisibility(bathymetryLayerIds, latest.current.bathymetryVisible);
    setLayersVisibility(trackLayerIds, true);
    applyLayerVisibility();
  }

  // The sole writer of griddap-highlight: a second writer in the overlay
  // effect ran later in the same commit and wiped the open grid's box.
  const applyDatasetFocus = useEffectEvent(() => {
    if (map.current) {
      const focusedDataset = hoveredDataset || inspectDataset;
      // The ramp follows the open page only: rescaling per hovered row would
      // set the whole map moving as the cursor swept the list.
      const rampPk =
        inspectDataset && inspectDataset.cdm_data_type !== "Grid"
          ? inspectDataset.pk
          : undefined;
      rampFocusPk.current = rampPk;
      if (focusedDataset?.cdm_data_type === "Grid") {
        // A griddap dataset has no map features: highlighting its pk would grey
        // the whole map. Draw its bbox instead.
        focusedDatasetPk.current = undefined;
        hoverHighlightPoints();
        setGriddapHighlight(focusedDataset.coverage_bbox_geojson);
      } else {
        focusedDatasetPk.current = focusedDataset?.pk;
        setGriddapHighlight(activeWmsOverlay ? activeWmsOverlay.bbox : null);
        hoverHighlightPoints(focusedDataset?.pk);
      }
      // hoverHighlightPoints skips everything until the layers have settled,
      // and clearing a focus has no later event to ride in on.
      applyTrackFocus();
    }
  });
  useEffect(
    () => applyDatasetFocus(),
    [hoveredDataset, inspectDataset, activeWmsOverlay],
  );

  useEffect(() => {
    const source = map.current?.getSource("griddap-coverage");
    if (source) source.setData(griddapCoverage || emptyFeatureCollection);
  }, [griddapCoverage]);

  // Owns the hex and point layers only; the ref keeps the choice through a WMS
  // overlay.
  const showObservationLayers = useEffectEvent(() => {
    if (!map.current || activeWmsOverlay) return;
    setLayersVisibility(observationLayerIds, dataLayersVisible);
  });
  useEffect(() => showObservationLayers(), [dataLayersVisible]);

  // The ref keeps the choice through a WMS overlay, which hides the depth wash.
  const showBathymetry = useEffectEvent(() => {
    if (!map.current || activeWmsOverlay) return;
    setLayersVisibility(bathymetryLayerIds, bathymetryVisible);
  });
  useEffect(() => showBathymetry(), [bathymetryVisible]);

  useEffect(() => {
    if (!map.current) return;
    map.current.setPaintProperty(
      "bathymetry-nonna",
      "color-relief-color",
      nonnaColorRamp(bathymetryPalette),
    );
  }, [bathymetryPalette]);

  // No setStyle() calls exist (language uses setLayoutProperty), so the
  // projection persists until toggled here.
  useEffect(() => {
    if (!map.current) return;
    map.current.setProjection({
      type: projection === "globe" ? "globe" : "mercator",
    });
    map.current.setLayoutProperty(
      POLAR_CAPS_LAYER_ID,
      "visibility",
      projection === "globe" ? "visible" : "none",
    );
  }, [projection]);

  // The camera settings are shared with ZoomToDataset, which compares them
  // against the live camera.
  useEffect(() => {
    if (!map.current || !zoomTarget?.geometry) return;
    const bounds = boundsFromGeoJson(zoomTarget.geometry);
    if (!bounds) return;
    map.current.fitBounds(bounds, {
      ...zoomToDatasetCamera(map.current),
      ...zoomTarget.camera,
      duration: 1000,
    });
  }, [zoomTarget]);

  // Set by the mount effect, which owns the hit-test.
  const askAtRef = useRef();
  // Declared after the zoom effect so a camera move requested in the same
  // render has started, and 'idle' waits for it to land.
  useEffect(() => {
    if (!map.current || !featureQueryRequest) return;
    const { lngLat } = featureQueryRequest;
    map.current.once("idle", () => askAtRef.current?.(lngLat));
    // A map already at rest never goes idle again on its own.
    map.current.triggerRepaint();
  }, [featureQueryRequest]);

  const followDrawRequest = useEffectEvent(() => {
    if (!drawRequest || !map.current) return;
    if (drawRequest.mode === "clear") {
      endDrawing();
      return;
    }
    if (drawRequest.mode === "shape") {
      showShape(drawRequest.ring);
      return;
    }
    map.current.getCanvas().style.cursor = "crosshair";
    deleteAllShapes();
    creatingPolygon.current = true;
    drawPolygon.current.changeMode(
      drawRequest.mode === "box" ? "draw_rectangle" : "draw_polygon",
    );
  });
  useEffect(() => followDrawRequest(), [drawRequest]);

  useEffect(() => {
    if (tileRetryRequest) tileRetry.retryExhausted();
  }, [tileRetryRequest, tileRetry]);

  const showWmsOverlay = useEffectEvent(() => {
    if (!map.current) return;
    removeWmsOverlay();
    if (!activeWmsOverlay) {
      revealedWmsPk.current = undefined;
      return;
    }
    renderWmsImage(activeWmsOverlay);
    map.current.on("movestart", invalidateWmsImage);
    const stopUpdating = onSettledMove(
      map.current,
      () => renderWmsImage(activeWmsOverlay),
      300,
    );
    setDataLayersVisibility(false);
    // Once per dataset: the user may have moved off it on purpose.
    if (revealedWmsPk.current !== activeWmsOverlay.pk) {
      revealedWmsPk.current = activeWmsOverlay.pk;
      revealBounds(boundsFromGeoJson(activeWmsOverlay.bbox), { frame: true });
    }
    return () => {
      map.current.off("movestart", invalidateWmsImage);
      stopUpdating();
      removeWmsOverlay();
    };
  });
  useEffect(() => showWmsOverlay(), [activeWmsOverlay, polygon]);

  useEffect(() => {
    invalidateHexRamp();
    applySelectionFilter();
  }, [polygon]);

  // A ref so replaying it can't be re-triggered by a later render.
  const sharedFeatureQueryAtRef = useRef(sharedFeatureQueryAt);

  useLayoutEffect(() => {
    latest.current = {
      activeWmsOverlay,
      bathymetryVisible,
      coverageRangeLevels,
      dataLayers,
      dataLayersVisible,
      depthToolActive,
      griddapCoverage,
      griddapExtents,
      mapQueryString,
      onDepthQuery,
      onFeatureQuery,
      onMarkerClick,
      onTilesFailed,
      onTrackClick,
      onViewportHexRange,
      onViewportPointRange,
      polygon,
      rangeLevels,
      scrubTime,
      selectedTrajectory,
      setHoveredDataset,
      setPolygon,
      t,
      tracksMode,
      trailingDays,
    };
  });

  const enterDepthTool = useEffectEvent(() => {
    if (!depthToolActive) return undefined;
    popup.remove();
    const canvas = map.current?.getCanvas();
    if (canvas) canvas.style.cursor = "crosshair";
    const exitOnEscape = (e) => {
      if (e.key === "Escape") onDepthToolExit();
    };
    window.addEventListener("keydown", exitOnEscape); // eslint-disable-line no-restricted-syntax -- keep: Escape leaves the depth-tool map mode
    return () => {
      window.removeEventListener("keydown", exitOnEscape);
      if (canvas) canvas.style.cursor = "grab";
    };
  });
  useEffect(() => enterDepthTool(), [depthToolActive]);

  // /tiles and /tiles/cells split the zoom range for the same selection and
  // take the same params, so the hex switch can't leave trajectory counts in
  // one and not the other.
  function tileUrls(queryString) {
    const filterSuffix = buildTileSuffix(
      queryString,
      latest.current.dataLayers,
    );
    return {
      tileQuery: `${server}/tiles/{z}/{x}/{y}.mvt${filterSuffix}`,
      cellTileQuery: `${server}/tiles/cells/{z}/{x}/{y}.mvt${filterSuffix}`,
    };
  }

  const reloadForQuery = useEffectEvent(() => {
    if (!reloadHexTiles()) return;
    // reloadForTracks refetches them for the same change.
    if (tracksShown()) markDataStale("tracks");
    setLoading(true);
    setPolygon(
      drawPolygon.current.getAll().features[0]?.geometry.coordinates[0],
    );
  });
  useEffect(() => reloadForQuery(), [mapQueryString]);

  // The track tiles carry trajectoryTypes too, so they refetch here, or a
  // switched-off geometry's lines would linger until the next scrub.
  const reloadForDataLayers = useEffectEvent(() => {
    if (!reloadHexTiles()) return;
    reloadTrackTiles();
    if (tracksShown()) markDataStale("tracks");
    applyLayerVisibility();
  });
  useEffect(() => reloadForDataLayers(), [dataLayers]);

  // Track lines come from their own /tiles/tracks source.
  const reloadForTracks = useEffectEvent(() => {
    applyLayerVisibility();
    reloadTrackTiles();
  });
  useEffect(
    () => reloadForTracks(),
    [tracksMode, mapQueryString, scrubTime, trailingDays],
  );

  // Framed only when the selection asks.
  const drawSelectedTrack = useEffectEvent(() => {
    if (!map.current) return undefined;
    // Picking a second platform mid-fetch is routine from the map, so the
    // in-flight request is abandoned rather than landing under the newer name.
    const abortController = new AbortController();
    const cancelWait = whenSource(
      map.current,
      "selected-track",
      async (source) => {
        if (!selectedTrajectory) {
          rawTrackRef.current = null;
          // Forgotten so re-picking the same platform frames it again.
          framedTrackRef.current = null;
          source.setData(emptyFeatureCollection);
          applyTrackFocus();
          return;
        }
        const { datasetPk, trajectoryId } = selectedTrajectory;
        const cacheKey = `${datasetPk}|${trajectoryId}`;
        if (rawTrackRef.current?.key !== cacheKey) {
          try {
            const track = await fetchJson(
              `${server}/trajectories/track?datasetPKs=${datasetPk}&trajectoryId=${encodeURIComponent(trajectoryId)}`,
              { signal: abortController.signal },
            );
            if (abortController.signal.aborted) return;
            rawTrackRef.current = {
              key: cacheKey,
              coordinates: track.coordinates,
              times: track.times,
              // null per fix for a plain Trajectory dataset; only
              // TrajectoryProfile fixes are records with an id.
              profileIds: track.profile_ids,
            };
          } catch (error) {
            if (error.name !== "AbortError") {
              reportError("track fetch failed", error);
            }
            return;
          }
        }
        // The full response stays cached; only the drawing is clipped. An empty
        // window draws nothing rather than leaving the last selection on screen.
        const features = selectedTrackFeatures(
          rawTrackRef.current,
          filterTimeWindow(mapQueryString),
          selectedTrajectory,
        );
        source.setData({ type: "FeatureCollection", features });
        applyTrackFocus();

        // A track clicked on the map is already under the cursor, so flying out
        // to the whole voyage would throw away the view; only a list pick asks
        // to frame. Once per selection: this re-runs as the time rail drags.
        if (!features.length || !selectedTrajectory.frameView) return;
        if (framedTrackRef.current === cacheKey) return;
        framedTrackRef.current = cacheKey;
        revealBounds(boundsOfFeatures(features), { frame: true });
      },
    );
    return () => {
      abortController.abort();
      cancelWait();
    };
  });
  useEffect(() => drawSelectedTrack(), [selectedTrajectory, mapQueryString]);

  useEffect(() => {
    if (!map.current) return undefined;
    const abortController = new AbortController();
    const cancelWait = whenSource(
      map.current,
      "mapped-record",
      async (source) => {
        source.setData(emptyFeatureCollection);
        if (!mappedRecord) return;
        const { datasetPk, recordId, frameView } = mappedRecord;
        let coordinates;
        try {
          ({ coordinates } = await fetchJson(
            `${server}/datasetRecordsList/location?datasetPKs=${datasetPk}&recordId=${encodeURIComponent(recordId)}`,
            { signal: abortController.signal },
          ));
        } catch (error) {
          if (error.name !== "AbortError") {
            reportError("record location fetch failed", error);
          }
          return;
        }
        if (!coordinates.length) return;
        const features = coordinates.map((coordinate) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: coordinate },
          properties: {},
        }));
        source.setData({ type: "FeatureCollection", features });
        if (frameView)
          revealBounds(boundsOfFeatures(features), { frame: true });
      },
    );
    return () => {
      abortController.abort();
      cancelWait();
    };
  }, [mappedRecord]);

  function applySelectionFilter() {
    const ring = latest.current.polygon;
    if (map.current?.getLayer("points-highlighted")) {
      map.current.setFilter(
        "points-highlighted",
        selectionHighlightFilter(ring),
      );
    }
    Object.entries(SELECTION_FILTERED_LAYERS).forEach(([layerId, filter]) => {
      if (!map.current?.getLayer(layerId)) return;
      map.current.setFilter(layerId, selectionLayerFilter(filter, ring));
    });
  }

  const createMap = useEffectEvent(() => {
    if (map.current) return;
    map.current = new MaplibreMap({
      container: mapContainer.current,
      // The projection is part of the style in MapLibre 5 and must be set here:
      // the projection effect's first run happens while map.current is null.
      style: {
        ...buildBasemapStyle(i18n.language, bathymetryPalette, projection),
        projection: { type: projection === "globe" ? "globe" : "mercator" },
      },
      // The default 'high-performance' wakes the discrete GPU on dual-GPU
      // laptops; circles and fills don't need it.
      canvasContextAttributes: { powerPreference: "low-power" },
      // The canvas can't be browsed by keyboard or screen reader; its label
      // points to the list that holds the same datasets.
      locale: { "Map.Title": t("mapCanvasLabel") },
      // The legend card builds the attribution control (see LegendFooter.jsx).
      attributionControl: false,
      ...(initialView.lat === undefined
        ? {}
        : {
            center: [initialView.lon, initialView.lat],
            zoom: initialView.zoom,
          }),
      // Esri serves a grey "not yet available" tile past its coverage, which is
      // z17 on remote Arctic coasts.
      maxZoom: 17,
    });
    // Not the constructor's `bounds`: the padding that keeps the box clear of
    // the sidebar needs the canvas.
    if (initialView.lat === undefined) {
      if (polygon) {
        map.current.fitBounds(boundsFromGeoJson({ coordinates: polygon }), {
          ...zoomToDatasetCamera(map.current),
          ...AREA_CAMERA,
          animate: false,
        });
      } else {
        map.current.fitBounds(defaultMapBounds, {
          padding: mapCoverPadding(map.current),
          animate: false,
        });
      }
    }
    onMapReady(map.current);

    map.current.dragRotate.disable();

    map.current.touchZoomRotate.disableRotation();

    // 'style.load', not 'load': 'load' waits for every basemap tile, and the
    // EMODnet rasters take seconds, so the data tiles queued behind them.
    map.current.once("style.load", () => {
      setColorStops();
      // Created via refs so the current switch, scrub window and focus apply
      // even though this handler runs once.
      trackFocusApplied.current = trackFocus();
      addDataLayers(
        map.current,
        {
          ...tileUrls(latest.current.mapQueryString),
          tracksQuery: buildTracksTileUrl(
            latest.current.mapQueryString,
            latest.current.scrubTime,
            latest.current.trailingDays,
          ),
          griddapCoverage: latest.current.griddapCoverage,
          tracksVisible: latest.current.tracksMode,
        },
        [
          observationOpacityStyle(dataRevealed.current ? 1 : 0),
          rampStyle(rampState()),
          trackFocusStyle(trackFocusApplied.current),
        ],
      );
      applySelectionFilter();

      applyLayerVisibility();

      // The picker may have been toggled off before the style finished loading.
      if (!latest.current.dataLayersVisible) {
        setLayersVisibility(observationLayerIds, false);
      }
      // A share link's WMS overlay can go up before there were layers to hide.
      if (latest.current.activeWmsOverlay) setDataLayersVisibility(false);
      // The style creates the depth rasters visible.
      if (!latest.current.bathymetryVisible) {
        setLayersVisibility(bathymetryLayerIds, false);
      }

      // mapbox-gl-draw only listens for clicks once map.loaded(), which waits
      // for every basemap tile, so the first clicks of a drawing were dropped.
      // Its layers need only the style, so it is re-added now with the map
      // reported loaded for that one call; re-adding resets the mode, so it's
      // re-entered.
      const draw = drawPolygon.current;
      const mode = draw.getMode();
      draw.changeMode("simple_select");
      map.current.removeControl(draw);
      map.current.loaded = () => true;
      map.current.addControl(draw, "bottom-right");
      delete map.current.loaded;
      // Restore the shape with the draw control. The map can be interactive
      // well before the last basemap tile lets "load" fire.
      const ring = latest.current.polygon;
      if (ring) {
        draw.add({
          type: "Feature",
          geometry: { type: "Polygon", coordinates: [ring] },
        });
      }
      if (mode !== "simple_select") draw.changeMode(mode);
    });

    map.current.once("load", loadTurfUnion);

    installHover(map.current, {
      popup,
      draw,
      latest,
      i18n,
      getRadiusRange: () => pointRadiusRange.current,
    });
    const askAt = installClick(map.current, {
      popup,
      draw,
      latest,
      i18n,
      creatingPolygon,
    });

    // Shift-drag also box-zooms (MapLibre's default); the box is selected too.
    let shiftBoxStart = null;
    map.current.on("mousedown", (e) => {
      if (e.originalEvent.shiftKey) shiftBoxStart = e.lngLat;
    });
    map.current.on("mouseup", (e) => {
      if (!shiftBoxStart) return;
      const [west, east] = [shiftBoxStart.lng, e.lngLat.lng].sort(
        (a, b) => a - b,
      );
      const [south, north] = [shiftBoxStart.lat, e.lngLat.lat].sort(
        (a, b) => a - b,
      );
      shiftBoxStart = null;
      setLoading(true);
      showShape([
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
      ]);
    });

    map.current.on("draw.create", () => {
      setLoading(true);
      if (drawPolygon.current.getAll().features.length > 1) {
        drawPolygon.current.delete(drawPolygon.current.getAll().features[0].id);
      }
      const feature = drawPolygon.current.getAll().features[0];
      setPolygon(feature.geometry.coordinates[0]);
      map.current.getCanvas().style.cursor = "unset";
      // draw.create fires from inside the changeMode() that's finishing the
      // drawing; a reentrant changeMode is deferred a tick.
      setTimeout(() => {
        drawPolygon.current?.changeMode("direct_select", {
          featureId: feature.id,
        });
      }, 0);
    });

    const commitDrawUpdate = debounce(() => {
      const feature = drawPolygon.current.getAll().features[0];
      if (feature) setPolygon(feature.geometry.coordinates[0]);
    }, DRAW_UPDATE_DEBOUNCE_MS);
    map.current.on("draw.update", commitDrawUpdate);

    // A tile's 'data' event fires before its first frame, so dimming it here
    // keeps out-of-focus cells from flashing their colour while panning.
    const dataSourceIds = ["cde-tiles", "cde-cells"];
    map.current.on("sourcedata", (e) => {
      if (!focusedDatasetPk.current) return;
      if (!e.tile || !dataSourceIds.includes(e.sourceId)) return;
      hoverHighlightPoints(focusedDatasetPk.current);
    });

    // Aborted requests (tiles left behind mid-zoom) don't fire 'error'. Any
    // listener stops MapLibre's own console.error, hence the log; the message,
    // since a minified error class logs as its two-letter name.
    // Esri imagery throws the odd transient 502 (logged as a CORS block, since
    // its error responses carry no Access-Control-Allow-Origin).
    const retriedSourceIds = [...DATA_SOURCE_IDS, "imagery"];
    map.current.on("error", (e) => {
      console.error(e.error?.message ?? e.error);
      if (!e.tile || !retriedSourceIds.includes(e.sourceId)) return;
      tileRetry.onError(e.sourceId, e.tile.tileID.canonical);
    });
    map.current.on("sourcedata", (e) => {
      if (!e.tile || !retriedSourceIds.includes(e.sourceId)) return;
      tileRetry.onLoad(e.sourceId, e.tile.tileID.canonical);
    });

    map.current.on("idle", () => {
      layersLoaded.current = true;
      // A focus set before the layers settled was skipped, and a zoom across
      // z7 switches the dimmed band without loading a tile.
      if (focusedDatasetPk.current) {
        hoverHighlightPoints(focusedDatasetPk.current);
      }
      setLoading(false);
    });

    // Within a tier, only the settled viewport measurement changes the scale.
    let previousZoom = map.current.getZoom();
    map.current.on("zoomend", () => {
      const zoom = map.current.getZoom();
      if (
        getCurrentRangeLevel(defaultRangeLevels, previousZoom) !==
        getCurrentRangeLevel(defaultRangeLevels, zoom)
      ) {
        setColorStops();
      }
      previousZoom = zoom;
    });
    // toArray() is [[west,south],[east,north]], the shape boundsIntersect
    // wants.
    const pushMapView = () => {
      const center = map.current.getCenter();
      setMapView({
        lat: center.lat,
        lon: center.lng,
        zoom: map.current.getZoom(),
        bounds: map.current.getBounds().toArray(),
      });
    };
    // A wheel zoom ends in a moveend at every pause; re-rendering the app and
    // rewriting the URL on each one stuttered the next notch.
    const stopPublishing = onSettledMove(
      map.current,
      pushMapView,
      MAP_VIEW_DEBOUNCE_MS,
    );
    // moveend doesn't fire until the first interaction, so seed at the reveal:
    // 'idle' waits on every tile, leaving the in-view count empty for as long
    // as the slowest source took.
    pushMapViewRef.current = pushMapView;
    // Replayed at 'idle', the earliest moment every hit-tested source is
    // rendered. Only the card is reproduced, not the click: a replayed click
    // could undo the selection and page the same link just restored.
    askAtRef.current = askAt;
    if (sharedFeatureQueryAtRef.current) {
      map.current.once("idle", () => {
        const lngLat = sharedFeatureQueryAtRef.current;
        if (!lngLat || !map.current) return;
        sharedFeatureQueryAtRef.current = null;
        askAtRef.current(lngLat);
      });
    }

    // No visible buttons: the top bar drives the modes via changeMode/deleteAll
    // (see the drawRequest effect), but the control must be added for them to
    // exist.
    map.current.addControl(drawPolygon.current, "bottom-right");
    return stopPublishing;
  });
  useEffect(() => createMap(), []);

  const setWmsPending = useMapDataLoading(map, setLoadingLayers);

  function invalidateWmsImage() {
    wmsRenderToken.current += 1;
    setWmsPending(false);
  }

  function removeWmsOverlay() {
    invalidateWmsImage();
    if (map.current.getLayer("wms-overlay")) {
      map.current.removeLayer("wms-overlay");
    }
    if (map.current.getSource("wms-overlay")) {
      map.current.removeSource("wms-overlay");
    }
    setDataLayersVisibility(true);
  }

  // ERDDAP's WMS is EPSG:4326-only, so the image is requested with extra
  // vertical resolution and warped to Mercator (see wmsUtilities). A spatial
  // filter clips the request to its bounding box; read through a ref so the
  // debounced moveend handler uses the current polygon.
  function renderWmsImage(overlay) {
    if (!map.current) return;
    // A GetMap for an earlier pan resolving after a newer one would paint stale
    // bounds.
    const token = ++wmsRenderToken.current;
    setWmsPending(false);
    const viewportBounds = clampBoundsForWms(map.current.getBounds());
    if (
      viewportBounds.south >= viewportBounds.north ||
      viewportBounds.west >= viewportBounds.east
    ) {
      return;
    }
    const bounds = intersectBoundsWithPolygonBbox(
      viewportBounds,
      latest.current.polygon,
    );
    // filter selection is entirely off-screen: nothing to draw
    if (!bounds) {
      const emptySource = map.current.getSource("wms-overlay");
      if (emptySource && map.current.getLayer("wms-overlay")) {
        map.current.setLayoutProperty("wms-overlay", "visibility", "none");
      }
      return;
    }
    if (map.current.getLayer("wms-overlay")) {
      map.current.setLayoutProperty("wms-overlay", "visibility", "visible");
    }
    const canvasElement = map.current.getCanvas();
    const outWidth = Math.min(canvasElement.clientWidth, 2048);
    const outHeight = Math.min(canvasElement.clientHeight, 2048);
    const url = buildWmsGetMapUrl({
      wmsUrl: overlay.wmsUrl,
      datasetId: overlay.datasetId,
      variable: overlay.variable.name,
      bounds,
      width: outWidth,
      height: Math.min(Math.round(outHeight * 1.75), 2048),
      time: overlay.time,
      elevation: overlay.elevation,
    });
    setWmsPending(true);
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (token !== wmsRenderToken.current || !map.current) return;
      // A share link's overlay can resolve before the style has loaded;
      // registered after the handler that adds the data layers it sits under.
      if (!map.current.getSource("cde-tiles")) {
        map.current.once("style.load", img.onload);
        return;
      }
      setWmsPending(false);
      let imageUrl;
      try {
        imageUrl = warpEquirectToMercator(
          img,
          bounds.south,
          bounds.north,
          outWidth,
          outHeight,
        ).toDataURL("image/png");
      } catch (error) {
        // canvas tainted (server without CORS headers) — show unwarped
        console.warn("WMS warp failed, using unwarped image", error);
        imageUrl = url;
      }
      const coordinates = [
        [bounds.west, bounds.north],
        [bounds.east, bounds.north],
        [bounds.east, bounds.south],
        [bounds.west, bounds.south],
      ];
      const source = map.current.getSource("wms-overlay");
      if (source) {
        source.updateImage({ url: imageUrl, coordinates });
      } else {
        map.current.addSource("wms-overlay", {
          type: "image",
          url: imageUrl,
          coordinates,
        });
        map.current.addLayer(
          {
            id: "wms-overlay",
            type: "raster",
            source: "wms-overlay",
            paint: { "raster-opacity": 0.85, "raster-fade-duration": 0 },
          },
          map.current.getLayer("coverage-hexes") ? "coverage-hexes" : undefined,
        );
      }
    };
    img.onerror = () => {
      if (token === wmsRenderToken.current) setWmsPending(false);
      console.warn(`WMS GetMap failed: ${url}`);
    };
    img.src = url;
  }

  // The reveal's own reportFirstPaint declines if the basemap is still
  // arriving; this closes it out.
  const watchFirstPaint = useEffectEvent(() => {
    if (!map.current) return;
    const check = () => reportFirstPaint();
    map.current.on("sourcedata", check);
    map.current.on("idle", check);
    return () => {
      map.current.off("sourcedata", check);
      map.current.off("idle", check);
    };
  });
  useEffect(() => watchFirstPaint(), []);

  // A source can finish before its tiles are drawn. Wait for that frame,
  // without waiting for unrelated imagery or tracks to go idle.
  const watchViewportRamp = useEffectEvent(() => {
    const instance = map.current;
    if (!instance) return;
    const measure = () => {
      refreshViewportHexRange();
      settleStaleData();
    };
    const schedule = () => {
      if (instance.isMoving()) return;
      instance.once("render", measure);
    };
    const onData = (event) => {
      if (!event.isSourceLoaded) return;
      if (HEX_SOURCE_IDS.includes(event.sourceId)) schedule();
      else if (event.sourceId === "tracks") settleStaleData();
    };
    const onMoveEnd = () => {
      panSettlePending.current = true;
      schedule();
    };
    instance.on("moveend", onMoveEnd);
    instance.on("sourcedata", onData);
    instance.on("idle", measure);
    return () => {
      instance.off("render", measure);
      instance.off("moveend", onMoveEnd);
      instance.off("sourcedata", onData);
      instance.off("idle", measure);
    };
  });
  useEffect(() => watchViewportRamp(), []);

  // The initial language is baked in at construction.
  useEffect(() => {
    if (!map.current) return;
    map.current.getCanvas().setAttribute("aria-label", t("mapCanvasLabel"));
    if (!map.current.isStyleLoaded()) return;
    LABEL_LAYER_IDS.forEach((id) => {
      if (map.current.getLayer(id)) {
        map.current.setLayoutProperty(
          id,
          "text-field",
          getLabelTextField(i18n.language),
        );
      }
    });
  }, [i18n.language, t]);

  return (
    <div
      ref={mapContainer}
      className="map"
      data-testid="map-container"
      data-projection={projection}
      data-map-ready={firstPainted || undefined}
    />
  );
}
