// The connection state behind the banner (13-console.md §4): connecting (quiet), connected (quiet), reconnecting, unreachable since a time.
// Fed by the event hub's stream, by request failures and by the browser's online/offline events. Pure reducer plus a tiny store.

export type ConnectionState =
  | { status: "connecting" }
  | { status: "connected" }
  | { status: "reconnecting"; since: string }
  | { status: "unreachable"; since: string };

export type ConnectionEvent = { type: "ok" | "fail" | "offline" | "online"; at: number };

/** How long failures last before "Reconnecting" becomes "Unreachable since". An editable setting. */
export const DEFAULT_UNREACHABLE_AFTER_MS = 15_000;

export function nextConnection(state: ConnectionState, e: ConnectionEvent, unreachableAfterMs: number): ConnectionState {
  if (e.type === "ok") return state.status === "connected" ? state : { status: "connected" };
  if (e.type === "online") return state;
  if (state.status === "reconnecting" || state.status === "unreachable") {
    if (state.status === "unreachable" || e.at - Date.parse(state.since) < unreachableAfterMs) return state;
    return { status: "unreachable", since: state.since };
  }
  return { status: "reconnecting", since: new Date(e.at).toISOString() };
}

export interface ConnectionStore {
  get(): ConnectionState;
  subscribe(fn: () => void): () => void;
  report(type: ConnectionEvent["type"]): void;
}

export function createConnectionStore(opts: { unreachableAfterMs?: number; now?: () => number } = {}): ConnectionStore {
  const after = opts.unreachableAfterMs ?? DEFAULT_UNREACHABLE_AFTER_MS;
  const now = opts.now ?? Date.now;
  let state: ConnectionState = { status: "connecting" };
  let flip: ReturnType<typeof setTimeout> | undefined;
  const subs = new Set<() => void>();
  const apply = (next: ConnectionState) => {
    if (next === state) return;
    state = next;
    // "Unreachable" arrives on its own clock, `since + after`, not on the next failure; recovery cancels it.
    if (flip !== undefined) {
      clearTimeout(flip);
      flip = undefined;
    }
    if (state.status === "reconnecting") {
      const left = Math.max(0, Date.parse(state.since) + after - now());
      flip = setTimeout(() => {
        flip = undefined;
        if (state.status === "reconnecting") apply({ status: "unreachable", since: state.since });
      }, left);
    }
    for (const f of [...subs]) f();
  };
  return {
    get: () => state,
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    report(type) {
      apply(nextConnection(state, { type, at: now() }, after));
    },
  };
}

/**
 * The hub probe: every `intervalMs` while connected, every `retryMs` while reconnecting or unreachable, so recovery shows within seconds.
 * `probe` is one light request; its answer feeds the store through the runtime's reporting fetch. Returns a stop function.
 */
export function startProbeLoop(o: {
  connection: ConnectionStore;
  probe: () => Promise<void> | void;
  intervalMs: number;
  retryMs: number;
  visible?: () => boolean;
}): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let wasDown = false;
  const isDown = () => {
    const s = o.connection.get().status;
    return s === "reconnecting" || s === "unreachable";
  };
  const schedule = () => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    wasDown = isDown();
    timer = setTimeout(
      async () => {
        timer = undefined;
        if (o.visible?.() !== false) {
          try {
            await o.probe();
          } catch {
            /* the store already heard */
          }
        }
        schedule();
      },
      wasDown ? o.retryMs : o.intervalMs,
    );
  };
  // A failure seen by another request moves the next probe to the fast beat; recovery returns it to the slow one.
  const unsub = o.connection.subscribe(() => {
    if (isDown() !== wasDown) schedule();
  });
  schedule();
  return () => {
    stopped = true;
    unsub();
    if (timer !== undefined) clearTimeout(timer);
  };
}
