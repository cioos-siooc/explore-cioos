import debounce from "lodash-es/debounce";

import { viewportCountRange } from "../../utilities";
import { featureHasDataset } from "./hitTest.js";

// A second gesture can start before the first one's trailing update runs.
export function onSettledMove(map, callback, delay) {
  const update = debounce(callback, delay);
  map.on("movestart", update.cancel);
  map.on("moveend", update);
  return () => {
    update.cancel();
    map.off("movestart", update.cancel);
    map.off("moveend", update);
  };
}

export function viewportRanges(features, focusPk) {
  const hexes = [];
  const points = [];
  for (const feature of features) {
    if (focusPk !== undefined && !featureHasDataset(feature, focusPk)) continue;
    const count = Number(feature.properties?.count);
    if (!Number.isFinite(count) || count <= 0) continue;
    (feature.layer.id === "points" ? points : hexes).push(count);
  }
  return { hex: viewportCountRange(hexes), point: viewportCountRange(points) };
}

// Keep the scale through small pans and empty water to avoid flicker.
export function panRange(painted, measured) {
  if (!measured || !painted) return measured ?? painted;
  const ratio = measured[1] / painted[1];
  return ratio > 2 || ratio < 0.5 ? measured : painted;
}
