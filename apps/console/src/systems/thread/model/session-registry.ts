// One live session per (api, thread), shared by every view that shows the thread (a pane and the floating bar open the same stream).
// Ref-counted: the stream starts with the first holder and closes when the last one lets go. All per-consumer state (the composer's
// refusal callback) stays out of ThreadSession's shared state: see `ThreadSession.addRefusalHandler` and `SendInput.from`.
import { runThreadWatch, type ThreadApi } from "../api";
import { ThreadSession } from "./session";

export interface SessionLease {
  session: ThreadSession;
  /** Lets go of this hold. Idempotent. */
  release: () => void;
  /** The stream gave up and the reader asks again: restarts the load and the stream for every holder. */
  retry: () => void;
}

/** Released sessions kept for an instant revisit; the least recently released beyond this are dropped. */
export const MAX_CACHED_SESSIONS = 8;

export class SessionEntry {
  readonly session: ThreadSession;
  private count = 0;
  private attempt = 0;
  private ctl: AbortController | null = null;
  /** The id of the last frame seen: a revisit resumes the stream from it. Cleared by a retry. */
  private cursor: string | undefined;

  get held(): boolean {
    return this.count > 0;
  }

  constructor(
    private readonly api: ThreadApi,
    private readonly id: string,
    private readonly onEmpty: () => void,
    private readonly onUse: () => void,
    private readonly snapshotWaitMs?: number,
  ) {
    this.session = new ThreadSession({ api, id });
  }

  private start(): void {
    this.session.setDisposed(false);
    if (this.attempt > 0) this.session.restart();
    const ctl = new AbortController();
    this.ctl = ctl;
    void runThreadWatch({
      api: this.api,
      id: this.id,
      signal: ctl.signal,
      ...(this.snapshotWaitMs !== undefined ? { snapshotWaitMs: this.snapshotWaitMs } : {}),
      ...(this.cursor !== undefined ? { cursor: this.cursor } : {}),
      onCursor: (c) => {
        this.cursor = c;
      },
      since: this.session.resumeSince,
      onDetail: this.session.applyDetail,
      onEvent: this.session.applyEvent,
      onState: this.session.setConnection,
      onError: this.session.fail,
    });
  }

  /** Takes one hold; the first one opens the stream. */
  acquire(): SessionLease {
    this.onUse();
    if (this.count++ === 0) this.start();
    let held = true;
    return {
      session: this.session,
      release: () => {
        if (!held) return;
        held = false;
        if (--this.count > 0) return;
        this.session.setDisposed(true);
        this.ctl?.abort();
        this.ctl = null;
        this.attempt = 0;
        this.onEmpty();
      },
      retry: () => {
        this.ctl?.abort();
        this.cursor = undefined;
        this.attempt += 1;
        this.start();
      },
    };
  }
}

const registry = new WeakMap<ThreadApi, Map<string, SessionEntry>>();

/** The entry of (api, id), created on first ask and not yet holding the stream: a view reads its session at render and acquires in an effect. */
export function sessionEntry(api: ThreadApi, id: string, snapshotWaitMs?: number): SessionEntry {
  let byId = registry.get(api);
  if (!byId) registry.set(api, (byId = new Map()));
  const map = byId;
  const held = map.get(id);
  if (held) return held;
  const entry: SessionEntry = new SessionEntry(
    api,
    id,
    () => {
      // Kept, not dropped: state and cursor serve the next visit. Re-inserted so map order is release order.
      if (map.get(id) !== entry) return;
      map.delete(id);
      map.set(id, entry);
      // Map order is release order for idle entries; held ones are never candidates.
      const idle: string[] = [];
      for (const [k, v] of map) if (!v.held) idle.push(k);
      for (const k of idle.slice(0, Math.max(0, idle.length - MAX_CACHED_SESSIONS))) map.delete(k);
    },
    // Re-registers an entry evicted while idle (a view read it at render, another release pushed it over the cap, then the effect acquires); held from here, the cap cannot drop it.
    () => void (map.get(id) !== entry && map.set(id, entry)),
    snapshotWaitMs,
  );
  map.set(id, entry);
  return entry;
}

/** Holds the shared session of thread `id`, opening its stream when nobody else holds it. Call `release` when the view goes. */
export function acquireSession(api: ThreadApi, id: string, snapshotWaitMs?: number): SessionLease {
  return sessionEntry(api, id, snapshotWaitMs).acquire();
}
