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
  let phase: GatePhase = o.forced === true ? "page" : "pending";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const subs = new Set<() => void>();
  const sync = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    const s = o.connection.get();
    if (s.status === "connected") ever = true;
    let next: GatePhase = o.forced === true ? "page" : "app";
    if (next === "app") {
      if (s.status === "connecting" && !ever) {
        const left = started + cap - now();
        if (left <= 0) next = "page";
        else {
          next = "pending";
          timer = setTimeout(sync, left);
        }
      } else if (s.status === "reconnecting" || s.status === "unreachable") {
        const left = ever ? Date.parse(s.since) + after - now() : 0;
        if (left <= 0) next = "page";
        else timer = setTimeout(sync, left);
      }
    }
    if (next !== phase) {
      phase = next;
      for (const f of [...subs]) f();
    }
  };
  // Listen to the connection only while someone listens to the gate: StrictMode (and any remount) disposes and resubscribes, and a gate
  // that detached for good at dispose would stay on "pending" forever.
  let off: (() => void) | undefined = o.connection.subscribe(sync);
  const detach = (): void => {
    off?.();
    off = undefined;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  sync();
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
    dispose() {
      detach();
    },
  };
}
