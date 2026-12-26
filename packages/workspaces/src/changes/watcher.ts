import { existsSync, statSync, watch as fsWatch } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, sep } from "node:path";

export interface WatcherClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
export interface WatcherOptions {
  root: string;
  isIgnored: (absPath: string) => boolean;
  /** Called with the dirty absolute paths, at most `maxPerSecond` times per second. */
  onFlush: (paths: Set<string>) => void;
  clock?: WatcherClock;
  /** Test seam: replaces fs.watch. The callback receives paths relative to root. */
  watch?: (root: string, cb: (rel: string) => void) => { close(): void };
  /** Default process.platform. Recursive native watching is used on darwin and win32 only; elsewhere directories are walked and watched one by one. */
  platform?: NodeJS.Platform;
  /** Test seam: a non-recursive watch on one directory. The callback receives the entry name. Throws (ENOSPC, EMFILE) trigger the poll fallback. */
  watchDir?: (dir: string, cb: (name: string) => void, onError: (e: unknown) => void) => { close(): void };
  /** Directory watches allowed per set before falling back to polling (default 4000). A process-wide budget (6000, under a typical host's inotify limit of 15248) also applies across all sets. */
  budget?: number;
  /** Paths (absolute) the poll fallback re-checks: journal-touched and dirty files. */
  pollPaths?: () => Iterable<string>;
  pollMs?: number;
  log?: (msg: string) => void;
  windowMs?: number;
  maxPerSecond?: number;
}

const realClock: WatcherClock = { now: Date.now, setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) };
const realWatch = (root: string, cb: (rel: string) => void) =>
  fsWatch(root, { recursive: true }, (_ev, name) => {
    if (name) cb(String(name));
  });

const realWatchDir = (dir: string, cb: (name: string) => void, onError: (e: unknown) => void) => {
  const w = fsWatch(dir, (_ev, name) => cb(name ? String(name) : ""));
  w.on("error", onError);
  return w;
};

/** Directory watches held by all watchers in this process. */
const watchBudget = { limit: 6000, used: 0 };

export type WatchMode = "native" | "dirs" | "poll";

/**
 * Watcher with a trailing coalescing window and a per-second flush cap. darwin: one native recursive watch. Elsewhere (Linux
 * inotify has a small per-user limit): the tree is walked lazily and every non-ignored directory gets its own non-recursive
 * watch, so node_modules and friends cost nothing. Over the budget, or on ENOSPC/EMFILE, it falls back to a low-rate poll
 * of the dirty paths only.
 */
export function createWatcher(opts: WatcherOptions): { close(): void; mode(): WatchMode } {
  const clock = opts.clock ?? realClock;
  const windowMs = opts.windowMs ?? 250;
  const minGap = 1000 / (opts.maxPerSecond ?? 4);
  let dirty = new Set<string>();
  let timer: unknown;
  let lastFlush = -Infinity;
  let closed = false;

  const note = (abs: string) => {
    if (closed || opts.isIgnored(abs)) return;
    dirty.add(abs);
    if (timer !== undefined) return;
    const delay = Math.max(windowMs, lastFlush + minGap - clock.now());
    timer = clock.setTimeout(() => {
      timer = undefined;
      lastFlush = clock.now();
      const batch = dirty;
      dirty = new Set();
      if (!closed && batch.size) opts.onFlush(batch);
    }, delay);
  };

  let mode: WatchMode = "native";
  let handle: { close(): void } | undefined;
  const dirWatches = new Map<string, { close(): void }>();
  let pollTimer: unknown;
  const budget = opts.budget ?? 4000;

  const closeDirs = () => {
    for (const w of dirWatches.values())
      try {
        w.close();
      } catch {
        /* gone */
      }
    watchBudget.used -= dirWatches.size;
    dirWatches.clear();
  };
  const startPoll = (why: string) => {
    if (mode === "poll" || closed) return;
    mode = "poll";
    closeDirs();
    try {
      handle?.close();
    } catch {
      /* gone */
    }
    opts.log?.(`change watcher for ${opts.root}: ${why}; polling dirty paths only`);
    // Only paths whose mtime or size moved since the last tick are noted, so an idle tree costs a few stats per tick.
    const seen = new Map<string, string>();
    const tick = () => {
      if (closed) return;
      if (opts.pollPaths)
        for (const p of opts.pollPaths()) {
          let sig = "gone";
          try {
            const st = statSync(p);
            sig = `${st.mtimeMs}:${st.size}`;
          } catch {
            /* absent */
          }
          if (seen.get(p) !== sig) {
            seen.set(p, sig);
            note(p);
          }
        }
      pollTimer = clock.setTimeout(tick, opts.pollMs ?? 5000);
    };
    pollTimer = clock.setTimeout(tick, opts.pollMs ?? 5000);
  };

  const dropDir = (abs: string) => {
    for (const [d, w] of [...dirWatches]) {
      if (d === abs || d.startsWith(abs + sep)) {
        try {
          w.close();
        } catch {
          /* gone */
        }
        dirWatches.delete(d);
        watchBudget.used--;
      }
    }
  };
  const watchTree = async (dir: string): Promise<void> => {
    if (closed || mode === "poll" || dirWatches.has(dir) || opts.isIgnored(dir)) return;
    if (dirWatches.size >= budget) return startPoll(`over the ${budget}-watch budget`);
    if (watchBudget.used >= watchBudget.limit) return startPoll(`over the process-wide ${watchBudget.limit}-watch budget`);
    try {
      const onError = (e: unknown) => {
        const code = (e as { code?: string })?.code;
        if (code === "ENOSPC" || code === "EMFILE") startPoll(`watch error (${code})`);
        else dropDir(dir);
      };
      dirWatches.set(
        dir,
        (opts.watchDir ?? realWatchDir)(
          dir,
          (name) => {
            const abs = name ? join(dir, name) : dir;
            note(abs);
            if (!name) return;
            if (dirWatches.has(abs) && !existsSync(abs)) dropDir(abs);
            else if (!dirWatches.has(abs)) void watchTree(abs).catch(() => undefined); // a new directory; files are not directories, readdir fails quietly
          },
          onError,
        ),
      );
      watchBudget.used++;
    } catch (e) {
      return startPoll(`cannot watch (${(e as { code?: string }).code ?? "error"})`);
    }
    let names: { name: string; isDirectory(): boolean }[];
    try {
      names = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const n of names) if (n.isDirectory()) await watchTree(join(dir, n.name));
  };

  const native = !opts.watchDir && (opts.platform ?? process.platform) !== "linux" && (opts.platform ?? process.platform) !== "freebsd";
  if (opts.watch || native) {
    try {
      handle = (opts.watch ?? realWatch)(opts.root, (rel) => note(join(opts.root, rel)));
      // A watched dir can disappear (worktree removed); never crash the daemon.
      (handle as { on?: (e: string, f: (e: unknown) => void) => void }).on?.("error", () => startPoll("watch error"));
    } catch (e) {
      startPoll(`cannot watch (${(e as { code?: string }).code ?? "error"})`);
    }
  } else {
    mode = "dirs";
    // The walk is lazy: it starts after this call returns, so opening a set adds nothing to spawn latency.
    setImmediate(() => {
      void watchTree(opts.root).catch(() => startPoll("walk failed"));
    });
  }

  return {
    close() {
      closed = true;
      if (timer !== undefined) clock.clearTimeout(timer);
      if (pollTimer !== undefined) clock.clearTimeout(pollTimer);
      timer = undefined;
      closeDirs();
      try {
        handle?.close();
      } catch {
        /* gone */
      }
    },
    mode: () => mode,
  };
}
