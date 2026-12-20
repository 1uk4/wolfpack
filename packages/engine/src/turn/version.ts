import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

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
 * Installed @earendil-works/pi-durable version (not exported by the package). In a CJS bundle pi-durable is not on disk,
 * so this returns "unknown" (no build step bakes a version in any more).
 */
export function engineVersion(): string {
  try {
    const here = import.meta.url ?? (typeof __filename === "string" ? __filename : undefined);
    return here ? readPiDurableVersion(here) : "unknown";
  } catch {
    return "unknown";
  }
}
