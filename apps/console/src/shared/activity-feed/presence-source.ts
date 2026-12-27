import type { PresenceSnapshot } from "@wolfpack/protocol";
import { classifyFailure } from "./classify-failure";

const BASE_MS = 1000;
const CAP_MS = 120_000;

/** Wait before retry number `attempt` (0-based): 1 s, doubling, never more than 2 minutes. */
export const retryDelayMs = (attempt: number): number => Math.min(CAP_MS, BASE_MS * 2 ** attempt);

export interface PresenceSourceOptions {
  load: () => Promise<PresenceSnapshot>;
  onSnapshot: (s: PresenceSnapshot) => void;
  /** Timer seam: returns a cancel function. Defaults to setTimeout. */
  schedule?: (fn: () => void, ms: number) => () => void;
  /** Subscribes `fn` to "the browser may be reachable again" (online, focus); returns the unsubscribe. */
  wake?: (fn: () => void) => () => void;
}

export interface PresenceSource {
  start(): void;
  /** Read now (after a resync); a no-op when stopped. */
  refresh(): void;
  stop(): void;
}

const timeout = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};
const browserWake = (fn: () => void) => {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", fn);
  window.addEventListener("focus", fn);
  return () => {
    window.removeEventListener("online", fn);
    window.removeEventListener("focus", fn);
  };
};

/**
 * Reads the hub's presence snapshot (GET /v1/activity/presence) so wolves already mid-thread show at once. A failed read retries with a doubling
 * delay (capped at 2 minutes) and again when the browser comes online or the tab is focused while that retry is pending. 403/404 (no activity on this hub) and 401 (the shell
 * signs out) stop quietly: no retry, no error.
 */
export function createPresenceSource(opts: PresenceSourceOptions): PresenceSource {
  const schedule = opts.schedule ?? timeout;
  let running = false;
  let attempt = 0;
  let cancel: (() => void) | undefined;
  let unwake: (() => void) | undefined;
  let gen = 0;

  async function read(): Promise<void> {
    cancel?.();
    cancel = undefined;
    const mine = ++gen;
    try {
      const snap = await opts.load();
      if (!running || mine !== gen) return;
      attempt = 0;
      opts.onSnapshot(snap);
    } catch (e) {
      if (!running || mine !== gen) return;
      if (classifyFailure(e) !== "error") return;
      cancel = schedule(() => {
        void read();
      }, retryDelayMs(attempt++));
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      attempt = 0;
      unwake = (opts.wake ?? browserWake)(() => {
        if (running && cancel) void read();
      }); // only while a retry is pending: a focus after a good read costs nothing
      void read();
    },
    refresh() {
      if (running) void read();
    },
    stop() {
      running = false;
      gen++;
      cancel?.();
      cancel = undefined;
      unwake?.();
      unwake = undefined;
    },
  };
}
