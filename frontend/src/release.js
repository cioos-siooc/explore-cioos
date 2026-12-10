const RELEASES_URL = "https://github.com/cioos-siooc/explore-cioos/releases";

// Production builds are tagged vX.Y.Z; staging is main-<sha> and dev has none.
export const RELEASE = process.env.SENTRY_RELEASE || "";

export function releaseNotesUrl(release) {
  return /^v\d+\.\d+\.\d+$/.test(release)
    ? `${RELEASES_URL}/tag/${release}`
    : RELEASES_URL;
}
