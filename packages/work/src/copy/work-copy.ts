/**
 * The local work copy (13-console.md §6, F12 task 7): workerd mirrors the work items its machine may read, so a wolf can answer
 * `task_query` while the hub is down, and says how old the answer is.
 *
 * Source: the Work API reads the hub already serves to this machine's token (`GET /v1/workspaces`, `GET /v1/work?domain=`, then `GET /v1/work/:id`
 * with `If-None-Match`). Scope is whatever the hub returns for that token; nothing is widened here. There is no work stream on the hub
 * yet, so this polls; an item whose ETag did not move costs one 304 and no write.
 *
 * On disk (`<dir>`, default `<configDir>/work-copy`):
 *   index.json        {version: 1, syncedAt: <ms>, items: {<id>: <etag>}}
 *   items/<id>.json   {id, etag, item, body}
 * Every file is written to a temp name and renamed. `syncedAt` moves only after a full pass; a failed pass changes nothing.
 * The wolf-side reader (packages/memory-extension/work-copy.ts) reads this same layout; keep the two in step.
 * The etag is the hub's per-item revision (`<epoch>.<revision>`); a write queued against the copy sends it as If-Match.
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const WORK_COPY_VERSION = 1;
/** A copy older than this is flagged stale in the answer. Configurable per machine; this is only the default (24 h). */
export const DEFAULT_WORK_COPY_STALE_MS = 24 * 3_600_000;

export interface WorkCopyEntry {
  id: string;
  etag: string;
  item: Record<string, unknown> & { id: string };
  body: string | null;
}
export interface WorkCopy {
  syncedAt: number;
  entries: WorkCopyEntry[];
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

const itemFile = (dir: string, id: string): string => join(dir, "items", `${encodeURIComponent(id)}.json`);

/** The copy as last synced, or undefined when none exists (or it is unreadable). */
export function readWorkCopy(dir: string): WorkCopy | undefined {
  try {
    const idx = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as { version?: number; syncedAt?: number; items?: Record<string, string> };
    if (idx.version !== WORK_COPY_VERSION || typeof idx.syncedAt !== "number" || !idx.items) return undefined;
    const entries: WorkCopyEntry[] = [];
    for (const id of Object.keys(idx.items)) {
      try {
        entries.push(JSON.parse(readFileSync(itemFile(dir, id), "utf8")) as WorkCopyEntry);
      } catch {
        /* a missing item file is left out; the next sync refetches it */
      }
    }
    return { syncedAt: idx.syncedAt, entries };
  } catch {
    return undefined;
  }
}

export interface SyncWorkCopyOptions {
  hubUrl: string;
  token: string;
  /** Sent as X-Wolf when the machine syncs for one wolf. */
  wolf?: string;
  dir: string;
  now?: () => number;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Where a skipped workspace is reported (the sync loop passes its log). */
  log?: (m: string) => void;
}
export interface SyncWorkCopyResult {
  fetched: number;
  unchanged: number;
  removed: number;
  /** Workspaces the hub failed to list (5xx) in this pass: their copies are kept as they were. */
  skipped?: string[];
}

export interface WorkCopySyncLoop {
  stop(): void;
}

/** Started by run.ts only when asked for (`workCopy` option or WORKERD_WORK_COPY=1; off by default). Never throws; a failed pass keeps the old copy. */
export function startWorkCopySync(o: SyncWorkCopyOptions & { everyMs?: number; log?: (m: string) => void }): WorkCopySyncLoop {
  let running = false;
  const pass = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await syncWorkCopy({ ...o, log: o.log });
    } catch (e) {
      o.log?.(`[workerd] work copy sync failed (${(e as Error).message}); keeping the copy from its last sync`);
    } finally {
      running = false;
    }
  };
  void pass();
  const t = setInterval(() => void pass(), o.everyMs ?? 60_000);
  t.unref?.();
  return { stop: () => clearInterval(t) };
}

/** One pass: list, fetch what changed, drop what left the readable set. Throws (changing nothing) when the hub cannot be read. */
export async function syncWorkCopy(o: SyncWorkCopyOptions): Promise<SyncWorkCopyResult> {
  const doFetch = o.fetch ?? fetch;
  const base = o.hubUrl.replace(/\/$/, "");
  const headers = { Authorization: `Bearer ${o.token}`, ...(o.wolf ? { "X-Wolf": o.wolf } : {}) };
  const get = (path: string, extra: Record<string, string> = {}) =>
    doFetch(`${base}${path}`, { headers: { ...headers, ...extra }, signal: AbortSignal.timeout(o.timeoutMs ?? 10_000) });

  let known: Record<string, string> = {};
  try {
    known = (JSON.parse(readFileSync(join(o.dir, "index.json"), "utf8")) as { items?: Record<string, string> }).items ?? {};
  } catch {
    /* first sync */
  }
  // `GET /v1/work` lists one workspace at a time: ask the registry for the workspaces, then list each one this token may read.
  const wsRes = await get("/v1/workspaces");
  if (!wsRes.ok) throw new Error(`workspace list: HTTP ${wsRes.status}`);
  const workspaces = ((await wsRes.json()) as { items?: Array<{ name: string }> }).items?.map((w) => w.name) ?? [];
  const ids: string[] = [];
  const skipped: string[] = [];
  for (const ws of workspaces) {
    const listRes = await get(`/v1/work?domain=${encodeURIComponent(ws)}&fields=summary`);
    if (listRes.status === 403 || listRes.status === 404) continue; // not readable by this token
    if (listRes.status >= 500) {
      // a server fault on one workspace: skip it, keep its copy, sync the others
      skipped.push(ws);
      o.log?.(`[workerd] work copy: listing workspace ${ws} failed (HTTP ${listRes.status}); keeping its copy from the last sync`);
      continue;
    }
    if (!listRes.ok) throw new Error(`work list ${ws}: HTTP ${listRes.status}`);
    for (const i of ((await listRes.json()) as { items?: Array<{ id: string }> }).items ?? []) ids.push(i.id);
  }

  mkdirSync(join(o.dir, "items"), { recursive: true, mode: 0o700 });
  const items: Record<string, string> = {};
  if (skipped.length) {
    // the skipped workspaces' items stay in the copy as they were
    for (const id of Object.keys(known)) {
      try {
        const e = JSON.parse(readFileSync(itemFile(o.dir, id), "utf8")) as WorkCopyEntry;
        if (skipped.includes(String(e.item.domain))) items[id] = known[id]!;
      } catch {
        /* no file: the next whole pass refetches it */
      }
    }
  }
  let fetched = 0;
  let unchanged = 0;
  for (const id of ids) {
    const have = known[id];
    const res = await get(`/v1/work/${encodeURIComponent(id)}`, have ? { "If-None-Match": `"${have}"` } : {});
    if (res.status === 304 && have) {
      items[id] = have;
      unchanged++;
      continue;
    }
    if (res.status === 404 || res.status === 403) continue; // left the readable set between the list and the read
    if (!res.ok) throw new Error(`work item ${id}: HTTP ${res.status}`);
    const j = (await res.json()) as { item: WorkCopyEntry["item"]; body?: string | null; etag?: string };
    const etag = j.etag ?? res.headers.get("etag")?.replace(/^W\//, "").replace(/"/g, "");
    if (!etag) throw new Error(`work item ${id}: the hub sent no etag`);
    writeAtomic(itemFile(o.dir, id), JSON.stringify({ id, etag, item: j.item, body: j.body ?? null } satisfies WorkCopyEntry));
    items[id] = etag;
    fetched++;
  }
  // The index moves last: a crash mid-pass leaves the old index pointing at files that are each whole.
  writeAtomic(join(o.dir, "index.json"), JSON.stringify({ version: WORK_COPY_VERSION, syncedAt: (o.now ?? Date.now)(), items }));
  let removed = 0;
  for (const f of readdirSync(join(o.dir, "items"))) {
    const id = decodeURIComponent(f.replace(/\.json$/, ""));
    if (f.endsWith(".json") && !(id in items)) {
      rmSync(join(o.dir, "items", f), { force: true });
      removed++;
    }
  }
  return { fetched, unchanged, removed, ...(skipped.length ? { skipped } : {}) };
}
