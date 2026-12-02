import { describe, it, expect } from "vitest";

import { rampExpression, toRampStops } from "./hexRamp.js";

const stops = (...colors) =>
  colors.map((color, index) => ({ stop: index * 10, color }));

describe("toRampStops", () => {
  it("keeps every colour opaque so the count never sets transparency", () => {
    expect(toRampStops(stops("#000000", "#ff0000"))).toEqual([
      [0, "#000000"],
      [10, "#ff0000"],
    ]);
  });
});

describe("rampExpression", () => {
  it("interpolates the property over the stops", () => {
    expect(
      rampExpression(
        [
          [0, "a"],
          [10, "b"],
        ],
        "count",
      ),
    ).toEqual(["interpolate", ["linear"], ["get", "count"], 0, "a", 10, "b"]);
  });

  it("falls back to a flat colour when there is nothing to interpolate", () => {
    expect(rampExpression([[0, "a"]], "count")).toBe("a");
    expect(rampExpression([], "count")).toBe("lightgrey");
  });
});
