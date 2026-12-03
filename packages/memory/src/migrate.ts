/**
 * Den migration (F9c): move a legacy den (`<den>/memory/topics`) to the focus layout and stamp the pool.
 *
 * A work item id `work-<domain>-<id>` names a domain, never a workspace. The workspace of an item comes from
 * the injected `resolveWorkspace`; an item it cannot resolve (or resolves to an invalid name) files to the inbox.
 *
 * Order: backup, copy topics to their places, rewrite the pool, write the layout marker, remove the old topic files.
 * A crash before the marker leaves the den legacy; a rerun redoes every step with the same result.
 */
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseFrontmatter } from "@wolfpack/engine";
import { WorkId } from "@wolfpack/kb-core";
import { writeFileAtomic } from "./atomic-write.js";
import { denTopicsDir } from "./den.js";
import { denLayout, isValidWorkspaceName, placeDir, placeKey, writeLayoutMarker, type Place } from "./layout.js";
import { withPoolLock } from "./pool-lock.js";
import { poolDir } from "./work-pending.js";

/** Thrown when the wolf is running: a live wolf appends to the pool and reads topics while we move them. */
export class WolfLiveError extends Error {
  constructor() {
    super("the wolf is running; stop it before migrating its den");
    this.name = "WolfLiveError";
  }
}

/**
 * The workspace of a work item, offline: its domain, read from the id `work-<domain>-<7id>` (the shape kb-core's WorkId
 * enforces). A thread's focus does the same: its workspace is the item's domain (wolfd/focus.ts, `item.domain`).
 * Undefined for anything that is not a work id.
 */
export async function workspaceOfWorkId(itemId: string): Promise<string | undefined> {
  const parsed = WorkId.safeParse(itemId);
  return parsed.success ? parsed.data.split("-")[1] : undefined;
}

export interface PlanOptions {
  /** Item id to the workspace it belongs to; undefined when unknown. */
  resolveWorkspace: (itemId: string) => Promise<string | undefined>;
}

export interface MigrationOptions extends PlanOptions {
  isLive: () => Promise<boolean>;
  dryRun?: boolean;
  now?: () => Date;
}

export interface TopicMove {
  id: string;
  from: string;
  /** The `place:` key: `workspace:<ws>`, `pack` or `inbox`. */
  place: string;
}

export interface MigrationPlan {
  /** True when the den is already in the focus layout: nothing to do. */
  alreadyMigrated: boolean;
  topics: TopicMove[];
  poolLinesToStamp: number;
  /** Items that named no usable workspace; their topics and observations stay unfocused (inbox). */
  unresolvedItems: string[];
}

export interface MigrationResult {
  plan: MigrationPlan;
  /** False for a dry run and for an already-migrated den. */
  applied: boolean;
  backupDir?: string;
}

interface Focus { workspace: string; itemId?: string; featureId?: string }
const poolFilePath = (den: string): string => join(poolDir(den), "observations.jsonl");

function makeResolver(opts: PlanOptions, unresolved: Set<string>) {
  const cache = new Map<string, string | undefined>();
  return async (itemId: string | undefined): Promise<string | undefined> => {
    if (!itemId) return undefined;
    if (!cache.has(itemId)) {
      let ws: string | undefined;
      try { ws = await opts.resolveWorkspace(itemId); } catch { ws = undefined; }
      cache.set(itemId, ws !== undefined && isValidWorkspaceName(ws) ? ws : undefined);
    }
    const ws = cache.get(itemId);
    if (!ws) unresolved.add(itemId);
    return ws;
  };
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

async function topicFiles(den: string): Promise<string[]> {
  try { return (await readdir(denTopicsDir(den))).filter((n) => n.endsWith(".md")).sort(); } catch { return []; }
}

async function readPool(den: string): Promise<string | undefined> {
  try { return await readFile(poolFilePath(den), "utf-8"); } catch { return undefined; }
}

function focusFor(o: Record<string, unknown>, work: string | undefined, feature: string | undefined, wsWork: string | undefined, wsFeature: string | undefined): Focus | undefined {
  if (wsWork) return { workspace: wsWork, itemId: work!, ...(feature && wsFeature === wsWork ? { featureId: feature } : {}) };
  if (wsFeature) return { workspace: wsFeature, featureId: feature! };
  void o;
  return undefined;
}

async function build(den: string, opts: PlanOptions): Promise<{ plan: MigrationPlan; placeOf: Map<string, Place>; stamps: Map<number, Focus> }> {
  const unresolved = new Set<string>();
  const resolve = makeResolver(opts, unresolved);
  const topics: TopicMove[] = [];
  const placeOf = new Map<string, Place>();
  for (const file of await topicFiles(den)) {
    const { fields } = parseFrontmatter(await readFile(join(denTopicsDir(den), file), "utf-8"));
    const work = str(fields.work);
    const feature = str(fields.feature);
    let place: Place = { kind: "inbox" };
    if (work || feature) {
      const ws = (await resolve(work)) ?? (await resolve(feature));
      if (ws) place = { kind: "workspace", workspace: ws };
    } else if (str(fields.domain) === "pack") {
      place = { kind: "pack" };
    }
    const id = file.slice(0, -3);
    placeOf.set(file, place);
    topics.push({ id, from: join("memory", "topics", file), place: placeKey(place) });
  }
  const stamps = new Map<number, Focus>();
  const pool = await readPool(den);
  if (pool) {
    const lines = pool.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]!.trim()) continue;
      let o: Record<string, unknown>;
      try { o = JSON.parse(lines[i]!) as Record<string, unknown>; } catch { continue; }
      if (!o || typeof o !== "object" || o.focus) continue;
      const work = str(o.work);
      const feature = str(o.feature);
      if (!work && !feature) continue;
      const f = focusFor(o, work, feature, await resolve(work), await resolve(feature));
      if (f) stamps.set(i, f);
    }
  }
  return { plan: { alreadyMigrated: false, topics, poolLinesToStamp: stamps.size, unresolvedItems: [...unresolved].sort() }, placeOf, stamps };
}

export async function planMigration(den: string, opts: PlanOptions): Promise<MigrationPlan> {
  if (denLayout(den) === "focus") return { alreadyMigrated: true, topics: [], poolLinesToStamp: 0, unresolvedItems: [] };
  return (await build(den, opts)).plan;
}

/** Set `place:` in the frontmatter block (replacing any old one); everything else stays byte for byte. */
function withPlace(text: string, key: string): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(text);
  if (!m) return `---\nplace: ${key}\n---\n\n${text}`;
  const kept = m[1]!.split("\n").filter((l) => !/^place\s*:/.test(l));
  return `---\n${[...kept, `place: ${key}`].join("\n")}\n---${m[2]}${text.slice(m[0].length)}`;
}

export async function applyMigration(den: string, opts: MigrationOptions): Promise<MigrationResult> {
  if (denLayout(den) === "focus") return { plan: await planMigration(den, opts), applied: false };
  if (opts.dryRun) return { plan: (await build(den, opts)).plan, applied: false };
  if (await opts.isLive()) throw new WolfLiveError();

  const now = opts.now ?? (() => new Date());
  const { plan, placeOf, stamps } = await build(den, opts);

  const backupDir = join(den, ".memory", "backup", `migrate-${now().toISOString().replace(/[:.]/g, "-")}`);
  await mkdir(backupDir, { recursive: true });
  await cp(denTopicsDir(den), join(backupDir, "topics"), { recursive: true }).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
  const pool = await readPool(den);
  if (pool !== undefined) await writeFile(join(backupDir, "observations.jsonl"), pool);

  for (const [file, place] of placeOf) {
    const text = await readFile(join(denTopicsDir(den), file), "utf-8");
    const dest = join(placeDir(den, place), file);
    await mkdir(dirname(dest), { recursive: true });
    await writeFileAtomic(dest, withPlace(text, placeKey(place)));
  }

  await withPoolLock(den, async () => {
    const current = await readPool(den);
    if (current === undefined) return;
    const lines = current.split("\n");
    let changed = false;
    // Re-derive from the locked read: stamps were computed on the earlier read, so match them by content.
    const byLine = new Map<string, Focus>();
    const before = (pool ?? "").split("\n");
    for (const [i, f] of stamps) byLine.set(before[i]!, f);
    const out = lines.map((l) => {
      const f = byLine.get(l);
      if (!f) return l;
      changed = true;
      return JSON.stringify({ ...(JSON.parse(l) as object), focus: f });
    });
    if (changed) await writeFileAtomic(poolFilePath(den), out.join("\n"));
  });

  await writeLayoutMarker(den, now());

  for (const file of placeOf.keys()) await rm(join(denTopicsDir(den), file), { force: true });
  return { plan, applied: true, backupDir };
}
