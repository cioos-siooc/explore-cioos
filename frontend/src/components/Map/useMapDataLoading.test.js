import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

import useMapDataLoading from "./useMapDataLoading.js";

function fakeMap() {
  const handlers = {};
  const loaded = { "cde-tiles": true, nonna: true };
  return {
    loaded,
    on: (type, fn) => (handlers[type] ??= new Set()).add(fn),
    off: (type, fn) => handlers[type]?.delete(fn),
    getSource: (id) => (id in loaded ? {} : undefined),
    isSourceLoaded: (id) => loaded[id],
    fire: (type, sourceId) =>
      handlers[type]?.forEach((fn) => fn({ dataType: "source", sourceId })),
  };
}

function setup() {
  const map = fakeMap();
  const setLoadingLayers = vi.fn();
  const { result, unmount } = renderHook(() =>
    useMapDataLoading({ current: map }, setLoadingLayers),
  );
  const loading = (busy, sourceId = "cde-tiles") => {
    map.loaded[sourceId] = !busy;
    map.fire(busy ? "dataloading" : "data", sourceId);
    act(() => vi.advanceTimersToNextFrame());
  };
  return { map, setLoadingLayers, loading, result, unmount };
}

describe("useMapDataLoading", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("names a layer whose load outlasts the delay, and clears it once settled", () => {
    const { setLoadingLayers, loading } = setup();
    loading(true);
    act(() => vi.advanceTimersByTime(280));
    expect(setLoadingLayers).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(20));
    expect(setLoadingLayers).toHaveBeenLastCalledWith(["observations"]);

    loading(false);
    act(() => vi.advanceTimersByTime(250));
    expect(setLoadingLayers).toHaveBeenLastCalledWith([]);
  });

  it("never announces a load that settles before the delay", () => {
    const { setLoadingLayers, loading } = setup();
    loading(true);
    loading(false);
    act(() => vi.advanceTimersByTime(1000));
    expect(setLoadingLayers).not.toHaveBeenCalled();
  });

  it("counts short gaps between waves as one load", () => {
    const { setLoadingLayers, loading } = setup();
    loading(true);
    act(() => vi.advanceTimersByTime(180));
    loading(false);
    act(() => vi.advanceTimersByTime(100));
    loading(true);
    act(() => vi.advanceTimersByTime(0));
    expect(setLoadingLayers).toHaveBeenLastCalledWith(["observations"]);
  });

  it("routes a source to its owning layer", () => {
    const { setLoadingLayers, loading } = setup();
    loading(true, "nonna");
    act(() => vi.advanceTimersByTime(300));
    expect(setLoadingLayers).toHaveBeenLastCalledWith(["bathymetry"]);
  });

  it("checks a burst of tile events once per frame", () => {
    const { map } = setup();
    const isSourceLoaded = vi.spyOn(map, "isSourceLoaded");
    for (let i = 0; i < 20; i += 1) map.fire("data", "cde-tiles");
    act(() => vi.advanceTimersToNextFrame());
    expect(isSourceLoaded).toHaveBeenCalledTimes(1);
  });

  it("names a pending WMS image and clears on unmount", () => {
    const { setLoadingLayers, result, unmount } = setup();
    act(() => result.current(true));
    act(() => vi.advanceTimersByTime(300));
    expect(setLoadingLayers).toHaveBeenLastCalledWith(["wmsOverlay"]);
    unmount();
    expect(setLoadingLayers).toHaveBeenLastCalledWith([]);
  });
});
