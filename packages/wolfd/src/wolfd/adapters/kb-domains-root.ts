import { join } from "node:path";
import { kbDomainsRoot } from "@wolfpack/kb-read";

/**
 * The KB domains root the wolf's kb tools and the visualizer read fence use, computed once.
 * KB_BASE (the mirror base) -> `<base>/domains`; else `<home>/.wolfpack/workerd/kb-mirror/domains`; else the same under `fallbackHome`.
 * An empty-string KB_BASE counts as unset.
 */
export function resolveKbDomainsRoot(env: { KB_BASE?: string }, home: string | undefined, fallbackHome: string): string {
  if (env.KB_BASE) return kbDomainsRoot(env.KB_BASE);
  return join(home || fallbackHome, ".wolfpack", "workerd", "kb-mirror", "domains");
}
