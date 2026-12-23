import type { IncomingMessage, ServerResponse } from "node:http";
import { WORKSPACE_EVENT_PATHS_MAX, type WorkspaceEvent } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import type { ChangeEvent } from "../ports/workspace.js";

const WS_EVENTS_MAX_SUBSCRIBERS = 8;
const WS_EVENTS_WINDOW_MS = 500;
const WS_EVENTS_RING = 256;
export const WS_EVENTS_KEEPALIVE_MS = 25_000;
/** A subscriber that stays backed up this long is closed. */
export const WS_EVENTS_BLOCKED_CLOSE_MS = 30_000;
/** Listeners and the ring outlive the last subscriber by this long, so a single browser reconnecting resumes cheaply. */
export const WS_EVENTS_GRACE_MS = 30_000;

export interface WorkspaceEventsTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
}

export interface WorkspaceEventsDeps {
  boot: string;
  changes?: { getSet(id: string): { threadId: string } | undefined; on(event: "change", fn: (ev: ChangeEvent) => void): () => void };
  branches?: { on(event: "update", fn: (root: string) => void): () => void };
  /** The sets (and their versions) that exist now, for the `hello` frame. */
  sets: () => Array<{ setId: string; version: number }>;
  now?: () => number;
  timers?: WorkspaceEventsTimers;
}

interface Entry {
  seq: number;
  key: string;
  ev: WorkspaceEvent;
}
interface Sub {
  res: ServerResponse;
  lastSent: number;
  queue: Map<string, Entry>;
  timer?: unknown;
  blocked: boolean;
  ka?: unknown;
  blockedTimer?: unknown;
}

type Pending =
  | { kind: "change"; ev: Extract<WorkspaceEvent, { type: "workspace.change" }>; paths: Set<string>; timer: unknown }
  | { kind: "branches"; timer: unknown };

const realTimers: WorkspaceEventsTimers = {
  setTimeout: (fn, ms) => {
    const h = setTimeout(fn, ms);
    h.unref();
    return h;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  setInterval: (fn, ms) => {
    const h = setInterval(fn, ms);
    h.unref();
    return h;
  },
  clearInterval: (h) => clearInterval(h as NodeJS.Timeout),
};

/**
 * One shared fan-out for GET /v1/wolves/:name/workspace/events. Tracker and branch listeners are attached while a client is
 * connected and for 30 s after the last one leaves. Per set, changes are coalesced over a 500 ms window; each stream sends at most one frame per 500 ms.
 */
export function createWorkspaceEvents(deps: WorkspaceEventsDeps) {
  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? realTimers;
  const subs = new Set<Sub>();
  const ring: Entry[] = [];
  const pending = new Map<string, Pending>();
  let graceTimer: unknown;
  let seq = 0;
  let detach: Array<() => void> = [];
  const at = () => new Date(now()).toISOString();

  const frame = (ev: WorkspaceEvent, id: number) => `id: ${deps.boot}:${id}\ndata: ${JSON.stringify(ev)}\n\n`;

  function write(sub: Sub, text: string): void {
    const res = sub.res;
    if (res.destroyed || res.writableEnded) return;
    if (sub.blocked) return; // backed up: everything (keepalives too) is dropped; the drain handler sends the one resync
    let ok: boolean;
    try {
      ok = res.write(text);
    } catch {
      try {
        res.end();
      } catch {
        /* already gone */
      }
      return;
    }
    if (!ok) {
      // Slow client: drop what is buffered, tell it to resync once it drains.
      sub.blocked = true;
      sub.queue.clear();
      if (sub.timer !== undefined) {
        timers.clearTimeout(sub.timer);
        sub.timer = undefined;
      }
      sub.blockedTimer = timers.setTimeout(() => {
        sub.blockedTimer = undefined;
        if (sub.blocked) {
          try {
            res.destroy();
          } catch {
            /* gone */
          }
        }
      }, WS_EVENTS_BLOCKED_CLOSE_MS);
      res.once("drain", () => {
        if (sub.blockedTimer !== undefined) {
          timers.clearTimeout(sub.blockedTimer);
          sub.blockedTimer = undefined;
        }
        sub.blocked = false;
        sub.lastSent = now();
        write(sub, frame({ type: "resync" }, seq));
      });
    }
  }

  function flushQueue(sub: Sub): void {
    sub.timer = undefined;
    if (sub.blocked || sub.queue.size === 0) return;
    // One frame per window: the oldest queued; the rest wait for the next window.
    const [key, entry] = sub.queue.entries().next().value as [string, Entry];
    sub.queue.delete(key);
    sub.lastSent = now();
    write(sub, frame(entry.ev, entry.seq));
    arm(sub);
  }
  function arm(sub: Sub): void {
    if (sub.timer !== undefined || sub.queue.size === 0 || sub.blocked) return;
    sub.timer = timers.setTimeout(() => flushQueue(sub), Math.max(0, sub.lastSent + WS_EVENTS_WINDOW_MS - now()));
  }

  function deliver(entry: Entry): void {
    for (const sub of subs) {
      if (sub.blocked) continue;
      const prev = sub.queue.get(entry.key);
      if (prev && prev.ev.type === "workspace.change" && entry.ev.type === "workspace.change") {
        // Same set still waiting: merge, keep the newest id so a resume from it is gap-free.
        const paths = [...new Set([...prev.ev.paths, ...entry.ev.paths])];
        sub.queue.set(entry.key, {
          ...entry,
          ev: {
            ...entry.ev,
            paths: paths.slice(0, WORKSPACE_EVENT_PATHS_MAX),
            truncated: prev.ev.truncated || entry.ev.truncated || paths.length > WORKSPACE_EVENT_PATHS_MAX,
          },
        });
      } else sub.queue.set(entry.key, entry);
      if (sub.timer === undefined && now() - sub.lastSent >= WS_EVENTS_WINDOW_MS) flushQueue(sub);
      else arm(sub);
    }
  }

  function emit(key: string, ev: WorkspaceEvent): void {
    const entry: Entry = { seq: ++seq, key, ev };
    ring.push(entry);
    if (ring.length > WS_EVENTS_RING) ring.shift();
    deliver(entry);
  }

  function onChange(ch: ChangeEvent): void {
    const key = `c:${ch.setId}`;
    const p = pending.get(key);
    if (p?.kind === "change") {
      for (const x of ch.paths) p.paths.add(x);
      p.ev.version = Math.max(p.ev.version, ch.version);
      return;
    }
    const threadId = deps.changes?.getSet(ch.setId)?.threadId;
    if (threadId === undefined) return; // unknown set: nothing sensible to say about it
    const ev: Extract<WorkspaceEvent, { type: "workspace.change" }> = {
      type: "workspace.change",
      setId: ch.setId,
      threadId,
      paths: [],
      truncated: false,
      version: ch.version,
      at: at(),
    };
    const paths = new Set(ch.paths);
    const timer = timers.setTimeout(() => {
      pending.delete(key);
      const all = [...paths];
      ev.paths = all.slice(0, WORKSPACE_EVENT_PATHS_MAX);
      ev.truncated = all.length > WORKSPACE_EVENT_PATHS_MAX;
      emit(key, ev);
    }, WS_EVENTS_WINDOW_MS);
    pending.set(key, { kind: "change", ev, paths, timer });
  }

  function onBranches(root: string): void {
    const key = `b:${root}`;
    if (pending.has(key)) return;
    const timer = timers.setTimeout(() => {
      pending.delete(key);
      emit(key, { type: "workspace.branches", root, at: at() });
    }, WS_EVENTS_WINDOW_MS);
    pending.set(key, { kind: "branches", timer });
  }

  function attach(): void {
    if (deps.changes) detach.push(deps.changes.on("change", onChange));
    if (deps.branches) detach.push(deps.branches.on("update", onBranches));
  }
  function release(): void {
    for (const d of detach) d();
    detach = [];
    for (const p of pending.values()) timers.clearTimeout(p.timer);
    pending.clear();
    // Events were not recorded while detached: an old cursor must not look gap-free.
    ring.length = 0;
    seq++;
  }

  function subscribe(req: IncomingMessage, res: ServerResponse): void {
    if (subs.size >= WS_EVENTS_MAX_SUBSCRIBERS) throw new HttpError("rate_limited", `at most ${WS_EVENTS_MAX_SUBSCRIBERS} workspace event streams`);
    const raw = req.headers["last-event-id"];
    const lastId = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
    const sub: Sub = { res, lastSent: now(), queue: new Map(), blocked: false };
    if (graceTimer !== undefined) {
      timers.clearTimeout(graceTimer);
      graceTimer = undefined;
    } // still attached: the ring is gap-free
    else if (subs.size === 0) attach();
    subs.add(sub);

    const hello = () => write(sub, frame({ type: "hello", boot: deps.boot, sets: deps.sets() }, seq));
    if (lastId === undefined || lastId === "") hello();
    else {
      const m = /^(.+):(\d+)$/.exec(lastId);
      const n = m ? Number(m[2]) : -1;
      const first = ring[0]?.seq;
      const stale = !m || m[1] !== deps.boot || n > seq || (n < seq && (first === undefined || n < first - 1));
      if (stale) {
        write(sub, frame({ type: "resync" }, seq));
        hello();
      } else for (const e of ring) if (e.seq > n) write(sub, frame(e.ev, e.seq));
    }
    write(sub, ": connected\n\n");
    sub.ka = timers.setInterval(() => write(sub, ": ka\n\n"), WS_EVENTS_KEEPALIVE_MS);

    const gone = () => {
      if (!subs.delete(sub)) return;
      timers.clearInterval(sub.ka);
      if (sub.timer !== undefined) timers.clearTimeout(sub.timer);
      if (sub.blockedTimer !== undefined) timers.clearTimeout(sub.blockedTimer);
      if (subs.size === 0)
        graceTimer = timers.setTimeout(() => {
          graceTimer = undefined;
          if (subs.size === 0) release();
        }, WS_EVENTS_GRACE_MS);
    };
    req.on("close", gone);
    res.on("close", gone);
  }

  let jobSeq = 0;
  /** Push a frame that is not derived from a tracker (rebuild progress). Never coalesced. */
  const publish = (ev: WorkspaceEvent): void => emit(`p:${++jobSeq}`, ev);
  return { subscribe, publish, subscribers: () => subs.size };
}
export type WorkspaceEvents = ReturnType<typeof createWorkspaceEvents>;
