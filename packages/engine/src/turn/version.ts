import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

/** In the install bundle (<root>/versions/<v>/wolfd/wolfd.mjs) pi-durable is not on disk; the bundle's own VERSION stamp (the bundle top, ../VERSION) names the engine build. */
function bundleStamp(from: string): string | undefined {
  try {
    const file = from.startsWith("file:") ? fileURLToPath(from) : from;
    const v = readFileSync(join(dirname(file), "..", "VERSION"), "utf8").trim();
    return v || undefined;
  } catch {
    return undefined;
  }
}

/** Installed @earendil-works/pi-durable version (not exported by the package); in the bundle layout, the bundle's VERSION stamp; else "unknown". */
export function engineVersion(): string {
  try {
    const here = import.meta.url ?? (typeof __filename === "string" ? __filename : undefined);
    if (!here) return "unknown";
    const v = readPiDurableVersion(here);
    return v === "unknown" ? (bundleStamp(here) ?? v) : v;
  } catch {
    const here = import.meta.url ?? (typeof __filename === "string" ? __filename : undefined);
    return (here && bundleStamp(here)) || "unknown";
  }
}
