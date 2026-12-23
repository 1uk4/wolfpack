import type { WatcherClock } from "../ports/workspace.js";

export interface ViewedRootsOptions {
  clock: WatcherClock;
  /** Most roots watched at once; the least recently viewed is released first. */
  max: number;
  idleMs?: number;
  startWatch: (root: string, onChange: () => void) => { close(): void };
  /** A watched root changed on disk (cached trees of it are stale). */
  onChange: (root: string) => void;
}

/** Watchers for the workspace roots the console is looking at: started on first view, released after idle, capped. Never throws. */
export function createViewedRoots(o: ViewedRootsOptions) {
  const idleMs = o.idleMs ?? 10 * 60_000;
  const live = new Map<string, { w: { close(): void }; timer: unknown }>();
  const drop = (root: string) => {
    const e = live.get(root);
    if (!e) return;
    live.delete(root);
    o.clock.clearTimeout(e.timer);
    try {
      e.w.close();
    } catch {
      /* already closed */
    }
  };
  return {
    touch(root: string): void {
      const e = live.get(root);
      if (e) {
        // re-insert: Map order is recency
        live.delete(root);
        o.clock.clearTimeout(e.timer);
        live.set(root, { w: e.w, timer: o.clock.setTimeout(() => drop(root), idleMs) });
        return;
      }
      while (live.size >= Math.max(1, o.max)) drop(live.keys().next().value as string);
      try {
        const w = o.startWatch(root, () => {
          try {
            o.onChange(root);
          } catch {
            /* ignore */
          }
        });
        live.set(root, { w, timer: o.clock.setTimeout(() => drop(root), idleMs) });
      } catch {
        /* unwatchable: the tree still serves, just not live */
      }
    },
    active: () => [...live.keys()],
    closeAll: () => {
      for (const r of [...live.keys()]) drop(r);
    },
  };
}
