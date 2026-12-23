// When the console swaps the whole app for the "Can't reach your pack" page. Reads the connection store (no poller of its own):
// cold open (never connected this session) and hub down -> page at once; a blip after a connection -> banner, then the page after PAGE_AFTER_MS.
import type { ConnectionStore } from "./connection";

/** How long a mid-session blip keeps the reconnecting banner before the page replaces the app. */
export const UNREACHABLE_PAGE_AFTER_MS = 30_000;

/** How long a cold open waits for the first probe before it gives up and shows the page. */
export const FIRST_CONTACT_CAP_MS = 8_000;

/** "pending": cold open, no answer yet (splash, no data). "page": unreachable. "app": render the app. */
export type GatePhase = "pending" | "page" | "app";

export interface UnreachableGate {
  get(): GatePhase;
  subscribe(fn: () => void): () => void;
  dispose(): void;
}

export function createUnreachableGate(o: {
  connection: ConnectionStore;
  afterMs?: number;
  capMs?: number;
  now?: () => number;
  forced?: boolean;
}): UnreachableGate {
  const after = o.afterMs ?? UNREACHABLE_PAGE_AFTER_MS;
  const now = o.now ?? Date.now;
  let ever = false;
  const cap = o.capMs ?? FIRST_CONTACT_CAP_MS;
  const started = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const subs = new Set<() => void>();
  // Pure read of the phase from the store (and how long until it may change); arms nothing.
  const read = (): { phase: GatePhase; wait?: number } => {
    const s = o.connection.get();
    if (s.status === "connected") ever = true;
    if (o.forced === true) return { phase: "page" };
    if (s.status === "connecting" && !ever) {
      const left = started + cap - now();
      return left <= 0 ? { phase: "page" } : { phase: "pending", wait: left };
    }
    if (s.status === "reconnecting" || s.status === "unreachable") {
      const left = ever ? Date.parse(s.since) + after - now() : 0;
      if (left <= 0) return { phase: "page" };
      return { phase: "app", wait: left };
    }
    return { phase: "app" };
  };
  let phase: GatePhase = read().phase;
  const sync = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const r = read();
    if (r.wait !== undefined) timer = setTimeout(sync, r.wait);
    if (r.phase !== phase) {
      phase = r.phase;
      for (const f of [...subs]) f();
    }
  };
  // Attached (store subscription + timer) only while someone listens: a gate that is created and discarded (StrictMode double-invokes
  // useMemo) leaks nothing, and a disposed one re-attaches on the next subscribe.
  let off: (() => void) | undefined;
  const detach = (): void => {
    off?.();
    off = undefined;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    get: () => phase,
    subscribe(fn) {
      subs.add(fn);
      if (off === undefined) {
        off = o.connection.subscribe(sync);
        sync();
      }
      return () => {
        subs.delete(fn);
        if (subs.size === 0) detach();
      };
    },
    dispose: detach,
  };
}
