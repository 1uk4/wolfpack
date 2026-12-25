import { readFileSync } from "node:fs";

/**
 * Per-component versions of the bundle workerd runs from (versions.json beside workerd.mjs, work-wolfpack-WSlke7K). Source mode has no
 * versions.json: report what is known (workerd's own version). Never throws.
 */
export function readBundleComponents(file: URL | string, workerdVersion?: string): Record<string, string> | undefined {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { components?: Record<string, unknown> };
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.components ?? {})) if (typeof v === "string" && v && v.length <= 64 && k.length <= 32) out[k] = v; // over-length: dropped, never truncated into a wrong value
    if (Object.keys(out).length) return out;
  } catch {
    // not running from a bundle
  }
  return workerdVersion ? { workerd: workerdVersion } : undefined;
}
