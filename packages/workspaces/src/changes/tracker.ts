import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { blobId, diffText, gitBlobIds, gitChangedPaths, gitHeadSha, gitMergeBase, gitShow, numstat } from "./diff.js";
import { gitBaseDiff, type BaseDiff } from "./git-adapter.js";
import { createIgnore } from "./ignore.js";
import { createWatcher, type WatcherClock } from "./watcher.js";
import { createSnapshots, isBinaryBuffer, MAX_TEXT_BYTES, underRoot } from "./snapshots.js";
import { isWithin } from "./within.js";
import type { ChangeEvent, ChangeSet, FileChange, FileSource } from "./types.js";

/** A file stamped this recently can be written again without its times moving, so its result is not reused. */
const RACY_MS = 2000;
const SCAN_PARALLEL = 4;

/** Only these say a file is not there; after any other error its state is unknown. */
const absent = (e: NodeJS.ErrnoException): undefined => {
  if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
};
const stamp = (p: string) => lstat(p, { bigint: true }).catch(absent);
const identity = (st: BigIntStats | undefined) => (st ? `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.mode}` : "gone");

export interface OpenSetInput {
  threadId: string;
  root: string;
  parentSetId?: string;
  baseRef?: string;
  ignore?: string[];
  workIds?: string[];
  /** Watch the tree for changes made outside the journal (default false). */
  watch?: boolean;
}

export interface ChangeTrackerOptions {
  denDir: string;
  emit?: (ev: ChangeEvent) => void;
  now?: () => number;
  /** Watcher timers; inject a fake in tests. */
  clock?: WatcherClock;
  /** Delay before a watcher starts, so it never competes with worktree creation or the install (default 0: next tick). */
  watchDelayMs?: number;
  log?: (msg: string) => void;
  unread?: string[];
}

interface SetState {
  meta: Omit<ChangeSet, "version" | "files"> & { files: FileChange[] };
  files: Map<string, FileChange>;
  sources: Map<string, FileSource>;
  dirty: Set<string>;
  openedAt: number;
  version: number;
  ignored: (abs: string) => boolean;
  queue: Promise<unknown>;
  /** Pre-image ref: merge-base of HEAD and baseRef, else HEAD in a repo, else none. Cached; refreshed on bash. */
  base?: Promise<string | undefined>;
  /** Commit the git-sourced pre-images were taken from. */
  gitBase?: string;
  /** Last result per file, with the identity of what it was computed from. */
  seen: Map<string, { key: string; result: FileChange | null }>;
  blobs?: { base: string; ids: ReturnType<typeof gitBlobIds> };
  /** Files found holding the content of `gitBase`, so no copy was written: the base is their pre-image. */
  atBase: Set<string>;
  logged: Set<string>;
  bashRun?: Promise<void>;
  bashAgain?: boolean;
  closed: boolean;
  watcher?: { close(): void };
  watchTimer?: NodeJS.Timeout;
}

export function createChangeTracker(opts: ChangeTrackerOptions) {
  const now = opts.now ?? Date.now;
  const snaps = createSnapshots(opts.denDir);
  const sets = new Map<string, SetState>();
  const listeners = new Set<(ev: ChangeEvent) => void>();
  /** Per thread, whatever may still write copies, including for sets already closed. */
  const writing = new Map<string, Set<Promise<unknown>>>();

  function hold<T>(threadId: string, job: Promise<T>): Promise<T> {
    const jobs = writing.get(threadId) ?? new Set();
    writing.set(threadId, jobs);
    const ended: Promise<unknown> = job.catch(() => undefined).then(() => jobs.delete(ended));
    jobs.add(ended);
    return job;
  }

  const publish = (ev: ChangeEvent) => {
    opts.emit?.(ev);
    for (const l of listeners) l(ev);
  };
  const need = (setId: string): SetState => {
    const s = sets.get(setId);
    if (!s) throw new Error(`unknown change set ${setId}`);
    return s;
  };
  const relOf = (s: SetState, p: string): string | null => {
    const rel = relative(s.meta.root, isAbsolute(p) ? p : join(s.meta.root, p));
    if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return null;
    return rel.split(sep).join("/");
  };

  const baseOf = (s: SetState): Promise<string | undefined> =>
    (s.base ??= (async () => {
      const { root, baseRef } = s.meta;
      if (baseRef) return (await gitMergeBase(root, baseRef)) || undefined;
      return (await gitHeadSha(root)) || undefined; // a fixed commit: a later commit must not move the base
    })());

  async function unchangedFromBase(s: SetState, rel: string, base: string, st: BigIntStats): Promise<boolean> {
    // Only plain text files: a binary or executable one is listed even with the base's content, as its copy reads differently.
    if (!st.isFile() || st.size > BigInt(MAX_TEXT_BYTES) || (st.mode & 0o111n) !== 0n) return false;
    if (s.blobs?.base !== base) s.blobs = { base, ids: gitBlobIds(s.meta.root, base) };
    const ids = await s.blobs.ids;
    const id = ids?.get(rel);
    if (!id) return false;
    const content = await readFile(join(s.meta.root, rel)).catch(absent);
    return !!content && !isBinaryBuffer(content) && blobId(content, id) === id;
  }

  async function compute(s: SetState, rel: string): Promise<FileChange | null> {
    const { threadId, id, root } = s.meta;
    const abs = join(root, rel);
    if (!(await underRoot(root, abs))) return null; // behind a symlinked directory
    let pre = await snaps.read(threadId, id, rel);
    const st = await stamp(abs);
    if (st?.isSymbolicLink()) return null; // symlinks are not tracked
    const base = pre ? undefined : await baseOf(s);
    const identify = async () => {
      const copy = pre?.kind === "text" ? await stamp(pre.path) : undefined;
      const key = [pre?.kind, pre ? "" : base, s.sources.get(rel), identity(st), identity(copy)].join("|");
      // Only the file can be rewritten unseen: a copy is written once, and a drop forgets the result.
      return { key, settled: !st || now() - Math.max(Number(st.mtimeMs), Number(st.ctimeMs)) >= RACY_MS };
    };
    let mark = await identify();
    const last = s.seen.get(rel);
    if (last?.key === mark.key) return last.result;
    s.seen.delete(rel);
    const done = (result: FileChange | null) => {
      if (mark.settled) s.seen.set(rel, { key: mark.key, result });
      return result;
    };
    if (!pre && base) {
      if (st && (await unchangedFromBase(s, rel, base, st))) {
        s.atBase.add(rel);
        s.gitBase = base;
        return done(null);
      }
      const shown = await gitShow(root, base, rel);
      if (shown === undefined) return null; // git failed: pre-image unknown, skip rather than show A
      await snaps.take(threadId, id, rel, abs, shown, { root });
      s.sources.set(rel, "git");
      s.atBase.delete(rel);
      s.gitBase = base;
      pre = await snaps.read(threadId, id, rel);
      mark = await identify();
    }
    let size = -1;
    let curBinary = false;
    try {
      const cur = await lstat(abs);
      if (cur.isFile()) {
        size = cur.size;
        curBinary = size > MAX_TEXT_BYTES || isBinaryBuffer((await readFile(abs)).subarray(0, 8000));
      }
    } catch (e) {
      absent(e as NodeJS.ErrnoException);
      size = -1;
    }
    const exists = size >= 0;
    const source = s.sources.get(rel) ?? "watcher";
    if (!pre) {
      // No snapshot and no git base (non-git root): the pre-image is unknown, so report M with no diff. Birthtime is not used: it is 0 on some Linux filesystems.
      if (!exists) return done(null);
      return done({ path: rel, status: "M", added: 0, removed: 0, binary: curBinary, source });
    }
    if (pre.kind === "absent") {
      if (!exists) return done(null);
      const c = curBinary ? { added: 0, removed: 0, failed: false } : await numstat(null, abs);
      const result: FileChange = { path: rel, status: "A", added: c.added, removed: c.removed, binary: curBinary, source };
      return c.failed ? result : done(result);
    }
    if (pre.kind === "binary" || curBinary) {
      return done({ path: rel, status: exists ? "M" : "D", added: 0, removed: 0, binary: true, source });
    }
    const c = await numstat(pre.path, exists ? abs : null);
    const result: FileChange | null =
      exists && c.same ? null : { path: rel, status: exists ? "M" : "D", added: c.added, removed: c.removed, binary: false, source };
    return c.failed ? result : done(result);
  }

  /** undefined for a file that could not be scanned: its entry stays, and the next scan tries again. */
  async function computeAll(s: SetState, rels: string[]): Promise<(FileChange | null | undefined)[]> {
    const out: (FileChange | null | undefined)[] = [];
    let next = 0;
    const worker = async () => {
      while (next < rels.length && !s.closed) {
        const i = next++;
        const rel = rels[i]!;
        out[i] = await compute(s, rel).catch((e: Error) => {
          s.dirty.add(rel);
          const line = `change tracker: ${rel}: ${e.message}`;
          if (!s.logged.has(line)) opts.log?.(line);
          s.logged.add(line);
          return undefined;
        });
      }
    };
    // All of them end before this does, so nothing is still running when the set's queue moves on.
    await Promise.all(Array.from({ length: SCAN_PARALLEL }, worker));
    return out;
  }

  /** One queue per set: refreshes and base-move drops never interleave, so a refresh that began under the old base cannot re-take a stale pre-image after the drop. */
  function enqueue<T>(s: SetState, fn: () => Promise<T>): Promise<T> {
    const job = hold(s.meta.threadId, s.queue.then(fn));
    s.queue = job.catch(() => undefined);
    return job;
  }

  /** Recompute the given paths (relative or absolute) and emit one event when anything changed. */
  function refresh(setId: string, paths: Iterable<string>): Promise<void> {
    const s = need(setId);
    const rels = new Set<string>();
    for (const p of paths) {
      const rel = relOf(s, p);
      if (rel && !s.ignored(join(s.meta.root, rel))) rels.add(rel);
    }
    return enqueue(s, async () => {
      const list = [...rels];
      const results = await computeAll(s, list);
      if (s.closed) return;
      const changed: string[] = [];
      for (const [i, rel] of list.entries()) {
        const next = results[i];
        if (next === undefined) continue;
        const prev = s.files.get(rel);
        if (JSON.stringify(prev) === JSON.stringify(next)) continue;
        if (next) s.files.set(rel, next);
        else s.files.delete(rel);
        changed.push(rel);
      }
      if (changed.length) {
        s.version++;
        s.meta.updatedAt = now();
        publish({ setId, paths: changed, version: s.version });
      }
    });
  }

  async function touch(s: SetState, rel: string, signal?: { aborted: boolean }): Promise<void> {
    const { threadId, id, root } = s.meta;
    const abs = join(root, rel);
    const take = (content?: Buffer | null) => snaps.take(threadId, id, rel, abs, content, { root, signal });
    // With content given, take() does not look at the file, so a symlink is left for it to refuse.
    const fromBase = s.atBase.has(rel) && !(await stamp(abs).catch(() => undefined))?.isSymbolicLink();
    const held = fromBase && s.gitBase ? await gitShow(root, s.gitBase, rel) : undefined;
    const source = held !== undefined && (await take(held)) ? "git" : (await take()) ? "journal" : undefined;
    if (source) {
      s.sources.set(rel, source);
      s.atBase.delete(rel);
    }
    s.dirty.add(rel);
  }

  function view(s: SetState): ChangeSet {
    return { ...s.meta, version: s.version, files: [...s.files.values()].sort((a, b) => a.path.localeCompare(b.path)) };
  }

  return {
    openSet(input: OpenSetInput): ChangeSet {
      const id = randomUUID();
      const ignore = createIgnore({
        root: input.root,
        extraGlobs: input.ignore,
        // A sub-agent worktree nested in this tree is its own set.
        childRoots: () => [...sets.values()].filter((o) => o.meta.id !== id && o.meta.root.startsWith(input.root + sep)).map((o) => o.meta.root),
      });
      const s: SetState = {
        meta: {
          id,
          threadId: input.threadId,
          parentSetId: input.parentSetId,
          root: input.root,
          files: [],
          workIds: input.workIds ?? [],
          baseRef: input.baseRef,
          updatedAt: now(),
        },
        files: new Map(),
        sources: new Map(),
        seen: new Map(),
        atBase: new Set(),
        logged: new Set(),
        dirty: new Set(),
        openedAt: now(),
        version: 0,
        queue: Promise.resolve(),
        closed: false,
        ignored: (abs) => ignore(abs) || (opts.unread ?? []).some((folder) => isWithin(folder, abs)),
      };
      sets.set(id, s);
      if (input.watch) {
        // Deferred: openSet stays synchronous and cheap; the watch starts after spawn work (brief, install) has had its turn.
        s.watchTimer = setTimeout(() => {
          s.watchTimer = undefined;
          if (s.closed || !sets.has(id)) return;
          try {
            s.watcher = createWatcher({
              root: input.root,
              isIgnored: s.ignored,
              clock: opts.clock,
              log: opts.log,
              pollPaths: () => [...s.dirty, ...s.files.keys()].map((r) => join(input.root, r)),
              onFlush: (paths) => {
                void refresh(id, paths).catch(() => undefined);
              },
            });
          } catch {
            /* unwatchable root: journal still works */
          }
        }, opts.watchDelayMs ?? 0);
        s.watchTimer.unref?.();
      }
      return view(s);
    },
    /** Call before a write: snapshots the pre-image once, then marks the path dirty. */
    async noteTouch(setId: string, absPath: string, signal?: { aborted: boolean }): Promise<void> {
      const s = need(setId);
      const rel = relOf(s, absPath);
      if (!rel || s.ignored(join(s.meta.root, rel))) return;
      await hold(s.meta.threadId, touch(s, rel, signal));
    },
    /** After a bash call: rescan dirty paths, plus everything git reports against the base. */
    async noteBash(setId: string): Promise<void> {
      const s = need(setId);
      // Coalesce: a bash call that ends while a scan runs asks for one more scan, not one each.
      if (s.bashRun) {
        s.bashAgain = true;
        return s.bashRun;
      }
      const scan = async () => {
        do {
          s.bashAgain = false;
          const paths = new Set([...s.dirty, ...s.files.keys()]);
          // In the set's queue, so no refresh straddles the base move.
          const base = await enqueue(s, async () => {
            // The merge-base with a baseRef can move under a bash call (rebase); a HEAD base is fixed once resolved.
            if (s.meta.baseRef || !(await s.base)) s.base = undefined;
            const b = await baseOf(s);
            if (b && s.gitBase && s.gitBase !== b) {
              // The base moved (fast-forward, rebase, fresher ref): git pre-images are stale. Journal pre-images stay.
              for (const [rel, src] of [...s.sources]) {
                if (src !== "git") continue;
                await snaps.drop(s.meta.threadId, setId, rel);
                s.sources.delete(rel);
                s.seen.delete(rel);
                paths.add(rel);
              }
              for (const rel of s.atBase) {
                s.seen.delete(rel);
                paths.add(rel);
              }
              s.atBase.clear();
              s.gitBase = b;
            }
            return b;
          });
          if (base) for (const p of await gitChangedPaths(s.meta.root, base)) paths.add(p);
          await refresh(setId, paths);
        } while (s.bashAgain);
      };
      s.bashRun = scan().finally(() => {
        s.bashRun = undefined;
      });
      return s.bashRun;
    },
    refresh,
    getSet(setId: string): ChangeSet | undefined {
      const s = sets.get(setId);
      return s && view(s);
    },
    listSets(threadId: string): ChangeSet[] {
      return [...sets.values()].filter((s) => s.meta.threadId === threadId).map(view);
    },
    async getDiff(setId: string, path: string): Promise<string> {
      const s = need(setId);
      const rel = relOf(s, path);
      if (!rel || s.ignored(join(s.meta.root, rel))) return "";
      s.seen.delete(rel);
      await refresh(setId, [rel]);
      const f = s.files.get(rel);
      if (!f || f.binary) return "";
      const pre = await snaps.read(s.meta.threadId, setId, rel);
      if (!pre || pre.kind === "binary") return "";
      return diffText(pre.kind === "text" ? pre.path : null, f.status === "D" ? null : join(s.meta.root, rel), rel);
    },
    /** Advisory git view against the set's base ref (source "git"); also merges work ids from `<merge-base>..HEAD` into the set. Journal data wins for files it tracks. */
    async baseDiff(setId: string): Promise<BaseDiff> {
      const s = need(setId);
      if (!s.meta.baseRef) return { files: [], workIds: [] };
      const d = await gitBaseDiff(s.meta.root, s.meta.baseRef, (p) => s.ignored(join(s.meta.root, p)));
      if (d.baseRef && d.baseRef !== s.meta.baseRef) {
        // Compare commits, not names: a fresher ref at the same merge-base keeps the pre-images valid.
        await enqueue(s, async () => {
          const before = await baseOf(s);
          s.meta.baseRef = d.baseRef;
          const after = (await gitMergeBase(s.meta.root, d.baseRef!)) || undefined;
          s.base = after === before ? Promise.resolve(before) : undefined;
        });
      }
      const merged = [...new Set([...s.meta.workIds, ...d.workIds])];
      if (merged.length !== s.meta.workIds.length) {
        s.meta.workIds = merged;
        s.meta.updatedAt = now();
      }
      return {
        files: d.files.filter((f) => !s.files.has(f.path)),
        workIds: d.workIds,
        ...(d.baseRef ? { baseRef: d.baseRef } : {}),
      };
    },
    /** Stops tracking and forgets the set (a resumed thread opens a fresh one); snapshots stay until closeThread. */
    closeSet(setId: string): void {
      const s = sets.get(setId);
      if (s) {
        s.closed = true;
        clearTimeout(s.watchTimer);
        s.watcher?.close();
        sets.delete(setId);
      }
    },
    async closeThread(threadId: string): Promise<void> {
      for (const [id, s] of [...sets])
        if (s.meta.threadId === threadId) {
          s.closed = true;
          clearTimeout(s.watchTimer);
          s.watcher?.close();
          sets.delete(id);
        }
      await Promise.all(writing.get(threadId) ?? []);
      writing.delete(threadId);
      await snaps.clearThread(threadId);
    },
    on(_event: "change", fn: (ev: ChangeEvent) => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
export type ChangeTracker = ReturnType<typeof createChangeTracker>;
