/**
 * Reader for the local work copy workerd writes (packages/workerd/src/services/work-copy.ts: same layout, keep the two in step):
 *   <dir>/index.json {version: 1, syncedAt: ms, items: {id: etag}}   <dir>/items/<id>.json {id, etag, item, body}
 * Used only when the hub does not answer a read: WorkClient serves `task_query` from it and says how old it is, and a write queued
 * meanwhile records the copy's etag as If-Match so a stale replay hits the hub's conflict card instead of overwriting.
 * Read-only here: wolves never write the copy.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { WorkItem } from "@wolfpack/kb/client";

/** Default age past which a copy is flagged stale (24 h). Override with WORKERD_WORK_COPY_STALE_MS. */
export const DEFAULT_STALE_MS = 24 * 3_600_000;

export interface CopyView {
  syncedAt: number;
  ageMs: number;
  stale: boolean;
  entries: Array<{ id: string; etag: string; item: WorkItem; body: string | null }>;
}

type Env = Record<string, string | undefined>;

/** WORKERD_WORK_COPY_DIR, else <WORKERD_CONFIG_DIR or ~/.wolfpack/workerd>/work-copy (where workerd writes it). */
export function workCopyDir(env: Env = process.env): string {
  return env.WORKERD_WORK_COPY_DIR?.trim() || join(env.WORKERD_CONFIG_DIR?.trim() || join(homedir(), ".wolfpack", "workerd"), "work-copy");
}

export function loadCopy(env: Env = process.env, now = Date.now()): CopyView | undefined {
  const dir = workCopyDir(env);
  try {
    const idx = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as { version?: number; syncedAt?: number; items?: Record<string, string> };
    if (idx.version !== 1 || typeof idx.syncedAt !== "number" || !idx.items) return undefined;
    const entries: CopyView["entries"] = [];
    for (const id of Object.keys(idx.items)) {
      try {
        entries.push(JSON.parse(readFileSync(join(dir, "items", `${encodeURIComponent(id)}.json`), "utf8")));
      } catch {
        /* a missing item is left out */
      }
    }
    const staleMs = Number(env.WORKERD_WORK_COPY_STALE_MS) > 0 ? Number(env.WORKERD_WORK_COPY_STALE_MS) : DEFAULT_STALE_MS;
    const ageMs = Math.max(0, now - idx.syncedAt);
    return { syncedAt: idx.syncedAt, ageMs, stale: ageMs > staleMs, entries };
  } catch {
    return undefined;
  }
}

/** The line a read answered from the copy ends with. */
export function copyLine(v: Pick<CopyView, "ageMs" | "stale">): string {
  const min = Math.floor(v.ageMs / 60_000);
  const age = min >= 120 ? `${Math.floor(min / 60)} h` : `${min} min`;
  return `(from local copy, ${age} old${v.stale ? "; STALE: the hub has not been reachable for a long time, treat as possibly out of date" : ""}; the hub is unreachable)`;
}

/** Answers a Work API GET path ("" or "?query" = list; "/<id>" = one item) from the copy; undefined when the copy cannot. */
export function answerFromCopy(v: CopyView, path: string): unknown | undefined {
  if (path === "" || path.startsWith("?")) {
    const q = new URLSearchParams(path.slice(1));
    const items = v.entries.map((e) => e.item).filter((i) => [...q].every(([k, val]) => (i as Record<string, unknown>)[k] === val));
    return { items };
  }
  const id = decodeURIComponent(path.replace(/^\//, ""));
  const e = v.entries.find((x) => x.id === id);
  return e ? { item: e.item, body: e.body, etag: e.etag } : undefined;
}

/** The copy's etag for an item, or undefined (no copy, or the item is not in it). */
export function copyEtag(id: string, env: Env = process.env): string | undefined {
  return loadCopy(env)?.entries.find((e) => e.id === id)?.etag;
}
