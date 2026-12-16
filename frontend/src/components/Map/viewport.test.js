import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { onSettledMove, panRange, viewportRanges } from "./viewport.js";

describe("viewport updates", () => {
  afterEach(() => vi.useRealTimers());

  it("cancels trailing updates when another gesture starts or the layer is removed", () => {
    vi.useFakeTimers();
    const map = new EventEmitter();
    const update = vi.fn();
    const stop = onSettledMove(map, update, 250);
    map.emit("moveend");
    vi.advanceTimersByTime(100);
    map.emit("movestart");
    vi.advanceTimersByTime(300);
    expect(update).not.toHaveBeenCalled();
    map.emit("moveend");
    vi.advanceTimersByTime(250);
    expect(update).toHaveBeenCalledOnce();
    map.emit("moveend");
    stop();
    map.emit("moveend");
    vi.advanceTimersByTime(500);
    expect(update).toHaveBeenCalledOnce();
  });

  it("keeps marker and coverage counts separate in one focused viewport", () => {
    const hit = (id, count, datasets = "[3]") => ({
      layer: { id },
      properties: { count, datasets },
    });
    const ranges = viewportRanges(
      [
        hit("coverage-hexes", 10),
        hit("points", 5),
        hit("points", 500, "[4]"),
        hit("points", -1),
        hit("coverage-hexes", null),
      ],
      3,
    );
    expect(ranges.hex[2]).toBe(10);
    expect(ranges.point[2]).toBe(5);
    expect(viewportRanges([hit("hexes", 20)]).point).toBeUndefined();
  });

  it("holds the painted scale over empty water or small changes and follows large changes", () => {
    const painted = [1, 10];
    expect(panRange(painted, undefined)).toBe(painted);
    expect(panRange(painted, [1, 20])).toBe(painted);
    expect(panRange(painted, [1, 25])).toEqual([1, 25]);
    expect(panRange(painted, [1, 4])).toEqual([1, 4]);
    expect(panRange(undefined, painted)).toBe(painted);
  });
});
