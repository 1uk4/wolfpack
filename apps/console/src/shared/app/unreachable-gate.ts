// When the console swaps the whole app for the "Can't reach your pack" page. Reads the connection store (no poller of its own):
// cold open (never connected this session) and hub down -> page at once; a blip after a connection -> banner, then the page after PAGE_AFTER_MS.
import type { ConnectionStore } from "./connection";

/** How long a mid-session blip keeps the reconnecting banner before the page replaces the app. */
export const UNREACHABLE_PAGE_AFTER_MS = 30_000;

export interface UnreachableGate {
  get(): boolean;
  subscribe(fn: () => void): () => void;
  dispose(): void;
}

export function createUnreachableGate(o: { connection: ConnectionStore; afterMs?: number; now?: () => number; forced?: boolean }): UnreachableGate {
  const after = o.afterMs ?? UNREACHABLE_PAGE_AFTER_MS;
  const now = o.now ?? Date.now;
  let ever = false;
  let show = o.forced === true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const subs = new Set<() => void>();
  const sync = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    const s = o.connection.get();
    if (s.status === "connected") ever = true;
    let next = o.forced === true;
    if (!next && (s.status === "reconnecting" || s.status === "unreachable")) {
      const left = ever ? Date.parse(s.since) + after - now() : 0;
      if (left <= 0) next = true;
      else timer = setTimeout(sync, left);
    }
    if (next !== show) {
      show = next;
      for (const f of [...subs]) f();
    }
  };
  const off = o.connection.subscribe(sync);
  sync();
  return {
    get: () => show,
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    dispose() {
      off();
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}
