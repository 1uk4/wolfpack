/** The versioned bundle asset name; the builder and scripts/stable-manifest.mjs both use it (kept dependency-free). */
export function bundleFileName(version) {
  return `wolfpack-bundle-${version.replace(/[^A-Za-z0-9._-]/g, "_")}.tar.gz`;
}
