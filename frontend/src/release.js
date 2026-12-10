const RELEASES_URL = "https://github.com/cioos-siooc/explore-cioos/releases";

// vX.Y.Z in production, main-<sha> on staging, dev-<sha> in a local build.
export const RELEASE = process.env.APP_RELEASE || "";

export function releaseNotesUrl(release) {
  return /^v\d+\.\d+\.\d+$/.test(release)
    ? `${RELEASES_URL}/tag/${release}`
    : RELEASES_URL;
}
