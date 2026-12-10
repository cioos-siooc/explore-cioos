import { describe, it, expect } from "vitest";

import { releaseNotesUrl } from "./release.js";

const RELEASES = "https://github.com/cioos-siooc/explore-cioos/releases";

describe("releaseNotesUrl", () => {
  it("points a production release at its own notes", () => {
    expect(releaseNotesUrl("v2.2.0")).toBe(`${RELEASES}/tag/v2.2.0`);
  });

  it.each(["main-33649c6", "", "v2.2"])(
    "points %j at the release history",
    (release) => {
      expect(releaseNotesUrl(release)).toBe(RELEASES);
    },
  );
});
