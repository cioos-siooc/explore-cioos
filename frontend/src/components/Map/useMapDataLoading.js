import { useEffect, useRef } from "react";

// Ids are ActivityTasks' label keys; MapContainer's DATA_LAYER_IDS picks the
// ones that show the map spinner.
const WATCHED_MAP_LAYERS = [
  { id: "observations", sources: ["cde-tiles", "cde-cells"] },
  { id: "tracks", sources: ["tracks", "selected-track"] },
  { id: "basemap", sources: ["ofm"] },
  { id: "bathymetry", sources: ["bathymetry", "nonna"] },
  { id: "imagery", sources: ["imagery"] },
  { id: "griddap", sources: ["griddap-coverage"] },
  { id: "wmsOverlay", sources: ["wms-overlay"] },
];
// Browser-cache hits resolve in a frame or two; announcing them would flash
// the badge on every wheel notch.
const ANNOUNCE_AFTER_MS = 300;
// Tiles arrive in waves with empty frames between; clearing instantly would
// flicker and keep resetting the announce countdown, so a load of several
// short waves would never be announced.
const SETTLE_MS = 250;

// A pan into unseen ground shows stretched parent tiles that look finished,
// and the half-zoom basemap swap makes all the fetches land at once. Reports
// (setLoadingLayers) which layers are still fetching. The returned
// setWmsPending covers the WMS GetMap, which is fetched outside MapLibre.
// Must be called after the hook that creates the map.
export default function useMapDataLoading(mapRef, setLoadingLayers) {
  const wmsPending = useRef(false);
  const syncWms = useRef(() => {});

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;

    const timers = new Map(
      WATCHED_MAP_LAYERS.map((layer) => [
        layer.id,
        { announceTimer: null, settleTimer: null, announced: false },
      ]),
    );
    let published = [];

    const publish = () => {
      const next = WATCHED_MAP_LAYERS.filter(
        (layer) => timers.get(layer.id).announced,
      ).map((layer) => layer.id);
      if (
        next.length === published.length &&
        next.every((id, index) => id === published[index])
      ) {
        return;
      }
      published = next;
      setLoadingLayers(next);
    };

    const pending = (layer) =>
      (layer.id === "wmsOverlay" && wmsPending.current) ||
      layer.sources.some(
        // isSourceLoaded throws on an unknown id (absent mid style-change).
        (id) => map.getSource(id) && !map.isSourceLoaded(id),
      );

    const sync = (layer) => {
      const state = timers.get(layer.id);
      if (pending(layer)) {
        clearTimeout(state.settleTimer);
        state.settleTimer = null;
        if (state.announced || state.announceTimer) return;
        state.announceTimer = setTimeout(() => {
          state.announceTimer = null;
          state.announced = true;
          publish();
        }, ANNOUNCE_AFTER_MS);
        return;
      }
      // See SETTLE_MS.
      if (state.settleTimer || (!state.announced && !state.announceTimer))
        return;
      state.settleTimer = setTimeout(() => {
        state.settleTimer = null;
        if (pending(layer)) return sync(layer);
        clearTimeout(state.announceTimer);
        state.announceTimer = null;
        if (state.announced) {
          state.announced = false;
          publish();
        }
      }, SETTLE_MS);
    };

    const syncAll = () => WATCHED_MAP_LAYERS.forEach(sync);
    syncWms.current = () =>
      sync(WATCHED_MAP_LAYERS.find((layer) => layer.id === "wmsOverlay"));

    // 'data'/'dataloading' fire per tile for every source, so each is routed to
    // its owning layer. 'idle' is the backstop, including sources dropped past
    // a layer's minzoom rather than loaded.
    const dirtyLayers = new Set();
    let frame;
    const flush = () => {
      frame = undefined;
      dirtyLayers.forEach(sync);
      dirtyLayers.clear();
    };
    const onSourceEvent = (e) => {
      if (e.dataType !== "source") return;
      const layer = WATCHED_MAP_LAYERS.find((l) =>
        l.sources.includes(e.sourceId),
      );
      if (!layer) return;
      dirtyLayers.add(layer);
      frame ??= requestAnimationFrame(flush);
    };
    map.on("dataloading", onSourceEvent);
    map.on("data", onSourceEvent);
    map.on("idle", syncAll);

    return () => {
      timers.forEach((state) => {
        clearTimeout(state.announceTimer);
        clearTimeout(state.settleTimer);
      });
      cancelAnimationFrame(frame);
      syncWms.current = () => {};
      map.off("dataloading", onSourceEvent);
      map.off("data", onSourceEvent);
      map.off("idle", syncAll);
      if (published.length) setLoadingLayers([]);
    };
  }, [mapRef, setLoadingLayers]);

  return (value) => {
    wmsPending.current = value;
    syncWms.current();
  };
}
