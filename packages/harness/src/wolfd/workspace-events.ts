import type { IncomingMessage, ServerResponse } from "node:http";
import { WORKSPACE_EVENT_PATHS_MAX, type WorkspaceEvent } from "@wolfpack/protocol";
import { HttpError } from "./http-error.js";
import type { ChangeEvent } from "./changes/index.js";

export const WS_EVENTS_MAX_SUBSCRIBERS = 8;
export const WS_EVENTS_WINDOW_MS = 500;
export const WS_EVENTS_RING = 256;
export const WS_EVENTS_KEEPALIVE_MS = 25_000;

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

interface Entry { seq: number; key: string; ev: WorkspaceEvent }
interface Sub {
  res: ServerResponse;
  lastSent: number;
  queue: Map<string, Entry>;
  timer?: unknown;
  blocked: boolean;
  ka?: unknown;
}

const realTimers: WorkspaceEventsTimers = {
  setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); h.unref(); return h; },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  setInterval: (fn, ms) => { const h = setInterval(fn, ms); h.unref(); return h; },
  clearInterval: (h) => clearInterval(h as NodeJS.Timeout),
};

/**
 * One shared fan-out for GET /v1/wolves/:name/workspace/events. Tracker and branch listeners are attached only while a client is
 * connected. Per set, changes are coalesced over a 500 ms window; each stream sends at most one frame per 500 ms.
 */
export function createWorkspaceEvents(deps: WorkspaceEventsDeps) {
  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? realTimers;
  const subs = new Set<Sub>();
  const ring: Entry[] = [];
  const pending = new Map<string, { ev: WorkspaceEvent; paths: Set<string>; timer: unknown }>();
  let seq = 0;
  let detach: Array<() => void> = [];
  const at = () => new Date(now()).toISOString();

  const frame = (ev: WorkspaceEvent, id: number) => `id: ${deps.boot}:${id}\ndata: ${JSON.stringify(ev)}\n\n`;

  function write(sub: Sub, text: string): void {
    const res = sub.res;
    if (res.destroyed || res.writableEnded) return;
    if (!res.write(text)) {
      // Slow client: drop what is buffered, tell it to resync once it drains.
      sub.blocked = true;
      sub.queue.clear();
      if (sub.timer !== undefined) { timers.clearTimeout(sub.timer); sub.timer = undefined; }
      res.once("drain", () => {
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
        sub.queue.set(entry.key, { ...entry, ev: { ...entry.ev, paths: paths.slice(0, WORKSPACE_EVENT_PATHS_MAX), truncated: prev.ev.truncated || entry.ev.truncated || paths.length > WORKSPACE_EVENT_PATHS_MAX } });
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
    if (p) {
      for (const x of ch.paths) p.paths.add(x);
      const ev = p.ev as Extract<WorkspaceEvent, { type: "workspace.change" }>;
      ev.version = Math.max(ev.version, ch.version);
      return;
    }
    const ev: Extract<WorkspaceEvent, { type: "workspace.change" }> = {
      type: "workspace.change", setId: ch.setId, threadId: deps.changes?.getSet(ch.setId)?.threadId ?? "", paths: [], truncated: false, version: ch.version, at: at(),
    };
    const paths = new Set(ch.paths);
    const timer = timers.setTimeout(() => {
      pending.delete(key);
      const all = [...paths];
      ev.paths = all.slice(0, WORKSPACE_EVENT_PATHS_MAX);
      ev.truncated = all.length > WORKSPACE_EVENT_PATHS_MAX;
      emit(key, ev);
    }, WS_EVENTS_WINDOW_MS);
    pending.set(key, { ev, paths, timer });
  }

  function onBranches(root: string): void {
    const key = `b:${root}`;
    if (pending.has(key)) return;
    const timer = timers.setTimeout(() => {
      pending.delete(key);
      emit(key, { type: "workspace.branches", root, at: at() });
    }, WS_EVENTS_WINDOW_MS);
    pending.set(key, { ev: { type: "resync" }, paths: new Set(), timer });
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
    if (subs.size === 0) attach();
    subs.add(sub);

    const hello = () => write(sub, frame({ type: "hello", boot: deps.boot, sets: deps.sets() }, seq));
    if (lastId === undefined || lastId === "") hello();
    else {
      const m = /^(.+):(\d+)$/.exec(lastId);
      const n = m ? Number(m[2]) : -1;
      const first = ring[0]?.seq;
      const stale = !m || m[1] !== deps.boot || n > seq || (n < seq && (first === undefined || n < first - 1));
      if (stale) { write(sub, frame({ type: "resync" }, seq)); hello(); }
      else for (const e of ring) if (e.seq > n) write(sub, frame(e.ev, e.seq));
    }
    res.write(": connected\n\n");
    sub.ka = timers.setInterval(() => { if (!res.destroyed && !res.writableEnded) res.write(": ka\n\n"); }, WS_EVENTS_KEEPALIVE_MS);

    const gone = () => {
      if (!subs.delete(sub)) return;
      timers.clearInterval(sub.ka);
      if (sub.timer !== undefined) timers.clearTimeout(sub.timer);
      if (subs.size === 0) release();
    };
    req.on("close", gone);
    res.on("close", gone);
  }

  return { subscribe, subscribers: () => subs.size };
}
export type WorkspaceEvents = ReturnType<typeof createWorkspaceEvents>;
