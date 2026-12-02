import { describe, expect, it } from "vitest";

import { hexFillOpacityAt, MARKER_MIN_ZOOM } from "./config.js";

describe("hexFillOpacityAt", () => {
  it("keeps every hex tier equally see-through below the markers", () => {
    expect(hexFillOpacityAt(2)).toBe(hexFillOpacityAt(MARKER_MIN_ZOOM - 1));
  });

  it("treats an unknown zoom as the widest tier", () => {
    expect(hexFillOpacityAt(undefined)).toBe(hexFillOpacityAt(0));
  });
});
