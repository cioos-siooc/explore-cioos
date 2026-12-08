import { useState, useEffect } from "react";
import {
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
} from "react-router";
import { useTranslation } from "react-i18next";

import {
  createDataFilterQueryString,
  createSelectionQueryString,
} from "../utilities.jsx";
import { wmsSliceParams } from "../wmsUtilities.js";
import { anyTrajectoryLayerOn, chosenDataLayerKeys } from "./dataLayers.js";
import { GROUP_NONE } from "./datasetGroups.js";
import {
  MINIMIZED_PARAM,
  PERIOD_PARAM,
  PLOT_PARAMS,
  RECORD_PARAM,
  TAB_PARAM,
  WIDE_PARAM,
} from "./selection/previewParams.js";
import { defaultTrailingDays } from "../components/config.js";
import { todayIso } from "../components/Controls/TimeRail/timeAxis.js";
import { useFilters } from "./filters/FilterProvider.jsx";
import { useMapState, useMapView } from "./map/MapStateProvider.jsx";
import { useSelection } from "./selection/SelectionProvider.jsx";
import { useUI } from "./ui/UIProvider.jsx";

// Sole owner of the URL format; reading it back happens where each state lives,
// from the opening address. It rebuilds the whole search string on every pan,
// so params owned elsewhere (SelectionProvider, usePreviewPlotParams) must be
// listed here or they vanish when the map moves.
const PRESERVED_PARAMS = [
  "server",
  TAB_PARAM,
  RECORD_PARAM,
  PERIOD_PARAM,
  ...PLOT_PARAMS,
];

// Enough decimals for the restored centre to land within about a pixel at that
// zoom (one pixel spans ~360 / (512 * 2^zoom) degrees), plus one for Mercator
// stretching at high latitudes. bounds is never read back from a link.
function cameraParams({ lat, lon, zoom }) {
  const decimals = Math.max(
    0,
    Math.ceil(Math.log10((512 * 2 ** zoom) / 360)) + 1,
  );
  return {
    ...(lat !== undefined ? { lat: Number(lat.toFixed(decimals)) } : {}),
    ...(lon !== undefined ? { lon: Number(lon.toFixed(decimals)) } : {}),
    zoom: Number(zoom.toFixed(2)),
  };
}

export default function UrlSync() {
  const [searchParams] = useSearchParams();
  const { i18n } = useTranslation();
  // No ?lang= means the user's stored choice (already resolved by i18n), not
  // English.
  const lang = searchParams.get("lang") || i18n.resolvedLanguage;
  const dataset = searchParams.get("dataset");
  const navigate = useNavigate();
  const location = useLocation();
  // Back/Forward land on an address written when that entry was left — before
  // the filters changed inside a sheet that Back has just closed, say — so a
  // pop is rewritten from the current state like any change to it. Held until
  // the next pop: the replace that ends one (the page load counts as a pop)
  // must not rewrite too, or it drops a param its writer just set.
  const navigationType = useNavigationType();
  const [poppedTo, setPoppedTo] = useState(location.key);
  if (navigationType === "POP" && location.key !== poppedTo) {
    setPoppedTo(location.key);
  }

  const { query } = useFilters();
  const { mapView } = useMapView();
  const {
    tracksMode,
    scrubTime,
    debouncedScrubTime,
    trailingDays,
    dataLayers,
    dataLayerChoices,
    dataLayersVisible,
    bathymetryVisible,
    griddapCoverageVisible,
    projection,
    activeWmsOverlay,
    featureQuery,
  } = useMapState();
  const {
    polygon,
    areaPlace,
    onlyInView,
    groupBy,
    highlightedRecord,
    selectedTrajectory,
    mappedRecord,
  } = useSelection();
  const { coverageAxis, taxonomyView, sidebarOpen } = useUI();
  const [isPageLoad, setIsPageLoad] = useState(true);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsPageLoad(false);
    if (isPageLoad) return;
    // Read live: this effect can run from a render that predates a click, and
    // render-time params would undo what that click just wrote.
    const current = new URLSearchParams(window.location.search);
    const dataset = current.get("dataset");
    const filterParams = new URLSearchParams(
      createDataFilterQueryString(query),
    );
    // Rectangle or coordinate ring; the API takes either (see /pointQuery).
    const selectionParams = new URLSearchParams(
      polygon ? createSelectionQueryString(polygon) : "",
    );
    const obj = {
      ...cameraParams(mapView),
      ...Object.fromEntries(filterParams),
      ...Object.fromEntries(selectionParams),
      ...(areaPlace
        ? {
            place: areaPlace.name,
            ...(areaPlace.cgndbid ? { placeId: areaPlace.cgndbid } : {}),
          }
        : {}),
      lang,
      ...(onlyInView ? { onlyInView: "true" } : {}),
      ...(groupBy && groupBy !== GROUP_NONE ? { groupBy } : {}),
      // Owned by useWideView.
      ...(current.get(WIDE_PARAM) ? { [WIDE_PARAM]: "1" } : {}),
      ...(dataset ? { dataset } : {}),
      ...(dataset && !sidebarOpen ? { [MINIMIZED_PARAM]: "1" } : {}),
      // Carried through only while a dataset is open, so they don't linger as
      // stale keys for a closed page.
      ...(dataset
        ? Object.fromEntries(
            PRESERVED_PARAMS.map((param) => [param, current.get(param)]).filter(
              ([, value]) => value !== null,
            ),
          )
        : {}),
      // Derived from state and likewise keyed to ?dataset=. These are the
      // HIGHLIGHT, distinct from ?preview=: they point a row out without
      // opening its plot.
      ...(activeWmsOverlay ? wmsSliceParams(activeWmsOverlay) : {}),
      ...(highlightedRecord ? { record: highlightedRecord.profileId } : {}),
      ...(selectedTrajectory ? { track: selectedTrajectory.trajectoryId } : {}),
      ...(mappedRecord ? { onMap: mappedRecord.recordId } : {}),
      // Map re-asks the question on load. Six decimals (~0.1 m) is past what
      // the hit-test can distinguish.
      ...(featureQuery
        ? { at: featureQuery.lngLat.map((n) => Number(n.toFixed(6))).join(",") }
        : {}),
    };
    // Only meaningful while a trajectory geometry is on; defaults on, so
    // 'tracks=false' is what needs saying.
    if (anyTrajectoryLayerOn(dataLayers) && !tracksMode) {
      obj.tracks = "false";
    }
    if (tracksMode && anyTrajectoryLayerOn(dataLayers)) {
      // Today is what a link without one opens on.
      if (scrubTime !== todayIso()) obj.scrubTime = scrubTime;
      if (trailingDays !== defaultTrailingDays) obj.trail = trailingDays;
    }
    const layersChosen = (choice) =>
      chosenDataLayerKeys(dataLayerChoices)
        .filter((key) => dataLayerChoices[key] === choice)
        .join(",");
    if (layersChosen("include")) obj.layers = layersChosen("include");
    if (layersChosen("exclude")) obj.excludeLayers = layersChosen("exclude");
    // Only non-default states, so an untouched map keeps its short link.
    if (!dataLayersVisible) obj.obs = "false";
    if (!bathymetryVisible) obj.bathy = "false";
    if (griddapCoverageVisible) obj.griddap = "true";
    if (projection === "globe") obj.globe = "true";
    if (coverageAxis !== "timeline") obj.coverageAxis = coverageAxis;
    if (taxonomyView !== "sunburst") obj.taxonomy = taxonomyView;
    const combined = new URLSearchParams(obj);
    // Replace, never push: an entry per pan would bury the entries that mean
    // something, and the entry's state rides along for back-to-list.
    navigate("?" + combined.toString(), {
      replace: true,
      state: location.state,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    query,
    mapView,
    polygon,
    areaPlace,
    onlyInView,
    groupBy,
    tracksMode,
    debouncedScrubTime,
    trailingDays,
    dataLayers,
    dataLayerChoices,
    dataLayersVisible,
    bathymetryVisible,
    griddapCoverageVisible,
    projection,
    activeWmsOverlay,
    featureQuery,
    highlightedRecord,
    selectedTrajectory,
    mappedRecord,
    coverageAxis,
    taxonomyView,
    sidebarOpen,
    dataset,
    poppedTo,
  ]);

  // `i18n` deliberately excluded: `lang` can still read last render's
  // resolvedLanguage on the render a changeLanguage() commits, and re-running
  // on it would switch the language straight back (FilterProvider.test.jsx's
  // language-switch case).
  useEffect(() => {
    if (lang !== i18n.language) {
      i18n.changeLanguage(lang);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  return null;
}
