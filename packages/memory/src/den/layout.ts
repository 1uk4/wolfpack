/**
 * Den layout (F9c, doc 08 §3): where a wolf's topics live.
 *
 *   legacy: <den>/memory/topics
 *   focus : <den>/<workspace>/topics, <den>/pack/topics, <den>/inbox (flat)
 *
 * A den is `focus` only once `<den>/memory/layout.json` says so; anything else reads as `legacy`.
 * The inbox here is the folder for topics with no workspace; it is not the contribution inbox lane.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../pool/atomic-write.js";

/** The legacy-layout topics directory: `<den>/memory/topics`. */
export const denTopicsDir = (den: string): string => join(den, "memory", "topics");

export type Place = { kind: "workspace"; workspace: string } | { kind: "pack" } | { kind: "inbox" } | { kind: "legacy" };

export type DenLayout = "legacy" | "focus";

export const LAYOUT_FOCUS_V1 = "focus-v1";

/**
 * Names a workspace may not take: every directory code already keeps at a den root, plus the two new places.
 * memory: den.ts topics/items/archive; wolfd: focus store and wolfd state; factory: factory/conversations;
 * .memory: observation pool and per-session tier; kb: denLocal (absorbed.ts, kb cli); logs: workerd supervisor;
 * usage: usage-log; extensions: den extensions loader; skills: wolf identity/context; viz: harness diagrams;
 * attachments, tasks, ledger: den-level dirs (agent, wolf-manager, kb-core activity ledger);
 * conversations, sessions: engine per-conversation and session dirs; pack, inbox: the F9c places; archive: a den-level folder name kept free.
 */
export const RESERVED_DIRS: readonly string[] = [
  "memory",
  "wolfd",
  "factory",
  "conversations",
  "sessions",
  ".memory",
  "kb",
  "logs",
  "usage",
  "extensions",
  "skills",
  "viz",
  "attachments",
  "tasks",
  "ledger",
  "pack",
  "inbox",
  "archive",
];

/** A workspace name is one safe path segment that is not a reserved directory. */
export function isValidWorkspaceName(name: string): boolean {
  if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) return false;
  return !RESERVED_DIRS.includes(name.toLowerCase());
}

export const layoutMarkerPath = (den: string): string => join(den, "memory", "layout.json");

export function denLayout(den: string): DenLayout {
  try {
    const v = JSON.parse(readFileSync(layoutMarkerPath(den), "utf-8")) as { layout?: unknown } | null;
    return v && v.layout === LAYOUT_FOCUS_V1 ? "focus" : "legacy";
  } catch {
    return "legacy";
  }
}

export async function writeLayoutMarker(den: string, now: Date): Promise<void> {
  await mkdir(join(den, "memory"), { recursive: true });
  await writeFileAtomic(layoutMarkerPath(den), JSON.stringify({ layout: LAYOUT_FOCUS_V1, migratedAt: now.toISOString() }) + "\n");
}

export function placeDir(den: string, place: Place): string {
  switch (place.kind) {
    case "legacy":
      return denTopicsDir(den);
    case "workspace":
      if (!isValidWorkspaceName(place.workspace)) throw new Error(`invalid workspace name: ${JSON.stringify(place.workspace)}`);
      return join(den, place.workspace, "topics");
    case "pack":
      return join(den, "pack", "topics");
    case "inbox":
      return join(den, "inbox");
  }
}

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Places that exist in this den. Legacy layout: just legacy. Focus layout: pack, inbox, then workspaces by name. */
export function listPlaces(den: string): Place[] {
  if (denLayout(den) === "legacy") return [{ kind: "legacy" }];
  const out: Place[] = [];
  if (isDir(join(den, "pack", "topics"))) out.push({ kind: "pack" });
  if (isDir(join(den, "inbox"))) out.push({ kind: "inbox" });
  let names: string[] = [];
  try {
    names = readdirSync(den).sort();
  } catch {
    /* no den */
  }
  for (const name of names) {
    if (!isValidWorkspaceName(name) || !isDir(join(den, name, "topics"))) continue;
    out.push({ kind: "workspace", workspace: name });
  }
  return out;
}

/** The frontmatter `place:` value: "workspace:<ws>", "pack", "inbox". Legacy has no key. */
export function placeKey(place: Place): string {
  if (place.kind === "workspace") return `workspace:${place.workspace}`;
  if (place.kind === "legacy") throw new Error("the legacy place has no key");
  return place.kind;
}

export function parsePlace(key: string): Place | undefined {
  if (key === "pack") return { kind: "pack" };
  if (key === "inbox") return { kind: "inbox" };
  if (key.startsWith("workspace:")) {
    const workspace = key.slice("workspace:".length);
    return isValidWorkspaceName(workspace) ? { kind: "workspace", workspace } : undefined;
  }
  return undefined;
}
