import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { blobLines, countText, lsFilesWithShas, status, type Exec } from "./git.js";
import type { Stats } from "./types.js";

const MAX_READ = 1024 * 1024;
const TEST_RE = /(\.(test|spec)\.[cm]?[jt]sx?$)|(^|\/)(__tests__|tests?)\/|_test\.[^/]+$/;
const isTestPath = (p: string): boolean => TEST_RE.test(p);

const MAX_BLOBS = 200_000;
export interface StatsCache {
  /** LRU by insertion order: a read re-inserts, the oldest entries go past MAX_BLOBS. */
  blobs: Map<string, { lines: number; binary: boolean }>;
  /** Working files (untracked or modified): root\0path:mtime:size -> lines. Pruned to the current set after each worktree. */
  files: Map<string, number>;
  maxBlobs?: number;
}
export const newStatsCache = (): StatsCache => ({ blobs: new Map(), files: new Map() });

function touchBlob(cache: StatsCache, sha: string): { lines: number; binary: boolean } | undefined {
  const v = cache.blobs.get(sha);
  if (v) {
    cache.blobs.delete(sha);
    cache.blobs.set(sha, v);
  }
  return v;
}
function putBlob(cache: StatsCache, sha: string, v: { lines: number; binary: boolean }): void {
  cache.blobs.delete(sha);
  cache.blobs.set(sha, v);
  const max = cache.maxBlobs ?? MAX_BLOBS;
  for (const k of cache.blobs.keys()) {
    if (cache.blobs.size <= max) break;
    cache.blobs.delete(k);
  }
}

/** Symlinks are skipped (lstat, O_NOFOLLOW): a link must never make us read outside the worktree. */
async function workLines(cache: StatsCache, root: string, rel: string, seen: Set<string>): Promise<{ lines: number; mtime: number } | undefined> {
  let st;
  try {
    st = await lstat(join(root, rel));
  } catch {
    return undefined;
  }
  if (!st.isFile()) return undefined;
  const key = `${root}\0${rel}:${st.mtimeMs}:${st.size}`;
  seen.add(key);
  const hit = cache.files.get(key);
  if (hit !== undefined) return { lines: hit, mtime: st.mtimeMs };
  let lines = 0;
  if (st.size <= MAX_READ) {
    try {
      const fh = await open(join(root, rel), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const buf = Buffer.alloc(st.size);
        const { bytesRead } = await fh.read(buf, 0, st.size, 0);
        lines = countText(buf.subarray(0, bytesRead)).lines;
      } finally {
        await fh.close();
      }
    } catch {
      return undefined;
    }
  }
  cache.files.set(key, lines);
  return { lines, mtime: st.mtimeMs };
}

export interface WorktreeStats {
  stats: Stats;
  dirty: boolean;
  dirtyMtime?: number;
}

/** Counts from the git index (never walks the filesystem); modified and untracked files are read once, bounded. */
export async function computeStats(
  exec: Exec,
  root: string,
  cache: StatsCache,
  yieldFn: () => Promise<void> = () => new Promise((r) => setImmediate(r)),
): Promise<WorktreeStats> {
  const [tracked, st] = await Promise.all([lsFilesWithShas(exec, root), status(exec, root)]);
  const over = new Map(st.map((e) => [e.path, e]));
  const need = [...new Set(tracked.filter((t) => !over.has(t.path) && !touchBlob(cache, t.sha)).map((t) => t.sha))];
  const got = await blobLines(exec, root, need, MAX_READ, yieldFn);
  for (const [k, v] of got) putBlob(cache, k, v);
  let files = 0,
    lines = 0,
    testLines = 0,
    dirtyMtime: number | undefined;
  const add = (p: string, n: number) => {
    files++;
    lines += n;
    if (isTestPath(p)) testLines += n;
  };
  for (const t of tracked) if (!over.has(t.path)) add(t.path, touchBlob(cache, t.sha)?.lines ?? 0);
  const seen = new Set<string>();
  for (const e of st) {
    if (e.deleted) continue;
    const w = await workLines(cache, root, e.path, seen);
    if (!w) continue;
    add(e.path, w.lines);
    if (dirtyMtime === undefined || w.mtime > dirtyMtime) dirtyMtime = w.mtime;
  }
  const prefix = `${root}\0`;
  for (const k of cache.files.keys()) if (k.startsWith(prefix) && !seen.has(k)) cache.files.delete(k);
  return { stats: { files, lines, testLines }, dirty: st.length > 0, ...(dirtyMtime !== undefined ? { dirtyMtime } : {}) };
}
