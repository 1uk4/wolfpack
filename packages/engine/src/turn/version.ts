import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// Replaced by the install bundle build (scripts/install/build-install-bundle.mjs): the bundle has no pi-durable package on disk.
declare const __WOLFPACK_PI_DURABLE_VERSION__: string | undefined;

/** Read @earendil-works/pi-durable's version by walking up from its resolved entry, resolving from `from` (a file path or URL). */
export function readPiDurableVersion(from: string): string {
  const require = createRequire(from);
  let dir = dirname(require.resolve("@earendil-works/pi-durable"));
  for (let i = 0; i < 6; i++) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      if (pkg.name === "@earendil-works/pi-durable") return String(pkg.version);
    } catch {
      /* keep walking up */
    }
    dir = dirname(dir);
  }
  return "unknown";
}

/**
 * @earendil-works/pi-durable version (not exported by the package): the one stamped at bundle time, else the installed package resolved from `from`
 * (default: this module), else "unknown".
 */
export function engineVersion(from?: string): string {
  if (typeof __WOLFPACK_PI_DURABLE_VERSION__ === "string") return __WOLFPACK_PI_DURABLE_VERSION__;
  try {
    const here = from ?? import.meta.url ?? (typeof __filename === "string" ? __filename : undefined);
    return here ? readPiDurableVersion(here) : "unknown";
  } catch {
    return "unknown";
  }
}
