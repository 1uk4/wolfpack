/**
 * The shared live connection to a wolf's workspace events (no React): one stream per wolf, ref-counted across subscribers.
 *   frames:    hello / workspace.change / workspace.branches / resync go to every subscriber; any other type is dropped
 *              (workspace.rebuild frames are coming and must not break old consoles).
 *   reconnect: after a failure or an end, reopen with backoff (1 s, 2 s, 4 s … capped at 30 s). The first frame of a reopened
 *              stream is preceded by a synthetic `resync`, so subscribers refetch what they missed.
 *   fallback:  while the stream is down (never opened, or between retries) a `resync` goes out every `pollMs` (10 s).
 *   close:     the last unsubscribe aborts the stream and clears the timers.
 */
import type { WorkspaceEvent } from "@wolfpack/protocol";

export interface LiveHubDeps {
  open(wolf: string, signal: AbortSignal): AsyncIterable<unknown>;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(t: unknown): void;
  pollMs?: number;
}
type Listener = (e: WorkspaceEvent) => void;
interface Entry {
  subs: Set<Listener>;
  ac: AbortController;
  timers: Set<unknown>;
  poll: unknown;
}

/** An old wolf answers 404 / not_found for routes it does not have yet. */
export function isMissingRoute(e: unknown): boolean {
  const x = e as { status?: number; code?: string } | null;
  return !!x && (x.status === 404 || x.code === "not_found");
}

const KNOWN = new Set(["hello", "workspace.change", "workspace.branches", "resync"]);
const BACKOFF_FIRST = 1_000;
const BACKOFF_MAX = 30_000;

export function createLiveHub(d: LiveHubDeps): { subscribe(wolf: string, fn: Listener): () => void; connections(): number } {
  const pollMs = d.pollMs ?? 10_000;
  const entries = new Map<string, Entry>();

  const emit = (e: Entry, ev: WorkspaceEvent) => {
    for (const fn of [...e.subs]) fn(ev);
  };
  const stopPoll = (e: Entry) => {
    if (e.poll !== undefined) {
      d.clearTimeout(e.poll);
      e.poll = undefined;
    }
  };
  const startPoll = (e: Entry) => {
    if (e.poll !== undefined || e.ac.signal.aborted) return;
    const arm = () => {
      e.poll = d.setTimeout(() => {
        if (e.poll === undefined) return;
        emit(e, { type: "resync" });
        arm();
      }, pollMs);
    };
    arm();
  };
  const sleep = (e: Entry, ms: number) =>
    new Promise<void>((ok) => {
      const t = d.setTimeout(() => {
        e.timers.delete(t);
        ok();
      }, ms);
      e.timers.add(t);
    });

  async function run(wolf: string, e: Entry): Promise<void> {
    let opened = false;
    let backoff = BACKOFF_FIRST;
    startPoll(e);
    while (!e.ac.signal.aborted) {
      let first = true;
      try {
        for await (const f of d.open(wolf, e.ac.signal)) {
          if (e.ac.signal.aborted) return;
          if (first) {
            first = false;
            stopPoll(e);
            backoff = BACKOFF_FIRST;
            if (opened) emit(e, { type: "resync" });
            opened = true;
          }
          const type = (f as { type?: unknown } | null)?.type;
          if (typeof type === "string" && KNOWN.has(type)) emit(e, f as WorkspaceEvent);
        }
      } catch (err) {
        // A 404 means this wolf has no events route: stop for good (retry only on page reload), no poll either.
        if (isMissingRoute(err)) {
          stopPoll(e);
          return;
        }
        // Otherwise refused or dropped: fall through to the retry.
      }
      if (e.ac.signal.aborted) return;
      startPoll(e);
      await sleep(e, backoff);
      backoff = Math.min(backoff * 2, BACKOFF_MAX);
    }
  }

  return {
    subscribe(wolf, fn) {
      let e = entries.get(wolf);
      if (!e) {
        e = { subs: new Set(), ac: new AbortController(), timers: new Set(), poll: undefined };
        entries.set(wolf, e);
        void run(wolf, e);
      }
      const entry = e;
      entry.subs.add(fn);
      return () => {
        entry.subs.delete(fn);
        if (entry.subs.size > 0) return;
        entry.ac.abort();
        stopPoll(entry);
        for (const t of entry.timers) d.clearTimeout(t);
        entry.timers.clear();
        if (entries.get(wolf) === entry) entries.delete(wolf);
      };
    },
    connections: () => entries.size,
  };
}
