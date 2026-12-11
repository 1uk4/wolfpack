/**
 * The declared-domain registry on a wolf: `<kbBase>/workspaces.json`, which KbSync writes from the hub's GET /v1/workspaces (the
 * pack's `workspaces`) after each sync. Each domain's label, description and colour. The hub itself reads pack.yaml directly.
 * See docs/architecture/decisions/0014-generated-domains-yaml.md (superseded in part).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface DomainRegistryEntry {
  label?: string;
  description?: string;
  /** Optional display colour override for the graph (any CSS colour string). */
  color?: string;
}

/** The file name, at the mirror root (`<kbBase>/workspaces.json`). */
export const WORKSPACES_FILE = "workspaces.json";

/** `<kbBase>/workspaces.json` when it exists, else null. */
export function resolveDomainsFile(kbBase?: string): string | null {
  if (!kbBase) return null;
  const f = join(kbBase, WORKSPACES_FILE);
  return existsSync(f) ? f : null;
}

/** Domain name -> label/description/colour, or null when `<kbBase>/workspaces.json` is missing, unreadable or malformed. */
export function readWorkspacesFile(kbBase: string): Record<string, DomainRegistryEntry> | null {
  const file = resolveDomainsFile(kbBase);
  if (!file) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf-8")) as { workspaces?: unknown };
    if (!Array.isArray(parsed.workspaces)) return null;
    const out: Record<string, DomainRegistryEntry> = {};
    for (const w of parsed.workspaces as Array<Record<string, unknown> | null>) {
      if (!w || typeof w.name !== "string" || !w.name) continue;
      out[w.name] = {
        ...(typeof w.label === "string" && w.label ? { label: w.label } : {}),
        ...(typeof w.description === "string" && w.description.trim() ? { description: w.description.trim() } : {}),
        ...(typeof w.color === "string" && w.color.trim() ? { color: w.color.trim() } : {}),
      };
    }
    return out;
  } catch {
    return null;
  }
}

/** Domain name -> label/description. Empty when the file is missing or unreadable. */
export function readDomainRegistry(kbBase: string): Record<string, DomainRegistryEntry> {
  return readWorkspacesFile(kbBase) ?? {};
}

export interface SubscribedDomain {
  name: string;
  label?: string;
  description?: string;
}

/**
 * The domains THIS wolf can see — i.e. the ones it is subscribed to.
 *
 * Source of truth, in order:
 *   1. `WOLF_DOMAINS` (comma-separated; exported from wolf.yaml `workspaces:`)
 *   2. the folders present under `<kbBase>/domains/` (the hub link only mirrors
 *      subscribed domains to a wolf)
 * Labels/descriptions are enriched from `<kbBase>/workspaces.json` when present.
 * Returns [] when nothing is configured — callers must stay generic then.
 */
export function listSubscribedDomains(
  kbBaseArg?: string,
  env: NodeJS.ProcessEnv = process.env,
): SubscribedDomain[] {
  const kbBase = kbBaseArg ?? env.KB_BASE;
  const registry = kbBase ? readDomainRegistry(kbBase) : {};
  let names = (env.WOLF_DOMAINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (names.length === 0 && kbBase) {
    try {
      names = readdirSync(join(kbBase, "domains"), { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("_") && !d.name.startsWith("."))
        .map((d) => d.name)
        .sort();
    } catch {
      names = [];
    }
  }
  return names.map((name) => ({ name, ...registry[name] }));
}

/** "a | b | c", or a generic hint when no domains are known. */
export function formatDomainChoices(domains: SubscribedDomain[]): string {
  return domains.length ? domains.map((d) => d.name).join(" | ") : "one of your subscribed domains";
}
