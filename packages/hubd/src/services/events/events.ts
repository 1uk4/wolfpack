/**
 * The hub event bus behind GET /v1/events: mints a monotonic sequence per event, keeps a bounded replay buffer, fans out to
 * open SSE subscribers. `work.changed` is fed from the work writer's append hook; `kb.changed` via `emitKbChanged` (KB commits).
 *
 * Wire: `id: <boot>:<seq>` + `data: <HubEvent json>`. A `resync` carries the CURRENT sequence as its id (0 when nothing has been
 * emitted), so storing it as Last-Event-ID resumes exactly after it.
 */
import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import {
  EVENT_SCOPE_ALLOW,
  PACK_ACTIVITY_EVENT_TYPE,
  V1_EVENT_SCHEMAS,
  matchesEventFilter,
  type ActivityEvent,
  type EventActor,
  type EventScope,
  type EventsQuery,
  type HubEvent as WireHubEvent,
  type PackGraphNodeKind,
  type V1EventType,
} from "@wolfpack/protocol";
import type { ActivityBus } from "../activity/bus.js";
import { isDoneStage } from "@wolfpack/kb-core";
import { HubError } from "../../server/errors.js";
import type { LedgerEvent } from "../work/work-writes.js";

const DEFAULT_EVENT_BUFFER = 1000;
const DEFAULT_MAX_EVENT_STREAMS = 128;
/** The sequenced legacy events (`emit`, plus `resync`): the wire union minus the typed v1 envelopes, which the bus mints through `emitV1`. */
type HubEvent = Exclude<WireHubEvent, { type: "graph.changed" | "activity.recorded" }>;
/** At most one `graph.changed` per node kind per this many ms (default 1000); changes inside the window merge into one trailing event. */
const DEFAULT_GRAPH_COALESCE_MS = 1000;
const KEEPALIVE_MS = 20_000;
const MAX_WRITABLE = 1_000_000;
/** An activity subscriber with more than this many bytes queued is too slow: it gets `resync` and is closed (about 500 frames). */
const ACTIVITY_MAX_BACKLOG_BYTES = 128 * 1024;

/** Where a stream's `pack.activity` frames come from: the caller's pack on the activity bus. */
export interface ActivityFeed {
  pack: string;
  bus: ActivityBus;
}

/** An event before the bus mints its id and timestamp. */
export type HubEventDraft = { [K in HubEvent["type"]]: Omit<Extract<HubEvent, { type: K }>, "id" | "at"> }[Exclude<HubEvent["type"], "resync">];

/**
 * A typed v1 event as the bus stores it (id = the sequence; the wire frame carries the full v1 envelope with id `<boot>:<seq>`).
 * `data` was validated against the protocol's schema for `type` before it was minted.
 */
export interface V1BusEvent {
  type: V1EventType;
  id: number;
  at: string;
  workspace?: string;
  actor: EventActor;
  data: unknown;
}
/** Anything on the bus: a legacy hub event or a typed v1 event. */
export type BusEvent = HubEvent | V1BusEvent;
const isV1 = (ev: BusEvent): ev is V1BusEvent => "actor" in ev;

/** A subscriber's server-side view of the stream: the `types` / `workspace` query and the token's scope. */
export interface EventView {
  filter: EventsQuery;
  /** null = a token that may see nothing but `resync`. */
  scope: EventScope | null;
}

/** The type of a legacy event with no v1 counterpart: no scope row allows its group, so no filtered view ever receives it. */
const UNKNOWN_EVENT_TYPE = "unknown.event";
/** Genuinely pack-wide v1 types: no workspace, they pass every workspace filter and bound. Any other event without a workspace is dropped by one. */
const PACK_WIDE_TYPES: ReadonlySet<string> = new Set([
  "presence.changed",
  "presence.load",
  "kb.curated",
  "pack.revision",
  "pack.skills-changed",
  "machine.online",
  "machine.offline",
  "wolf.state-changed",
  "update.state-changed",
  "needs-you.changed",
  "thread.changed",
  "message.changed",
]);

/**
 * The v1 type + workspace a legacy hub event is filtered as (F1c/F7 own real v1 payloads; emitted payloads are NOT changed).
 * Workspace = the event's `domain` when it has one.
 *  - work.changed         -> work.created / work.deleted / work.archived / work.assigned / work.stage-changed (ledger work.staged), else work.updated
 *  - work-request-changed -> request.created (pending) | request.decided (approved/rejected)
 *  - work-graduated       -> work.graduated
 *  - kb.changed           -> kb.committed
 *  - sweep_started / sweep_item / sweep_progress / sweep_finished -> kb.curated
 *  - typed v1 events (emitV1) are filtered as their own type and workspace
 *  - anything new         -> unknown.event (reaches no filtered view until mapped)
 * Pack-wide (pass any workspace filter or bound): presence.changed and kb.curated without a domain. A work, request or kb event
 * WITHOUT a domain is not pack-wide: workspace-filtered and workspace-bound subscribers do not get it.
 */
export function legacyEventView(ev: BusEvent): { type: string; workspace?: string } | undefined {
  if (isV1(ev)) return { type: ev.type, ...(ev.workspace ? { workspace: ev.workspace } : {}) };
  const domain = (ev as { domain?: string }).domain;
  const ws = domain ? { workspace: domain } : {};
  switch (ev.type) {
    case "resync":
      return undefined;
    case "work.changed": {
      const map: Record<string, string> = {
        "work.created": "work.created",
        "work.deleted": "work.deleted",
        "work.archived": "work.archived",
        "work.assigned": "work.assigned",
        "work.staged": "work.stage-changed",
      };
      return { type: map[ev.event] ?? "work.updated", ...ws };
    }
    case "work-request-changed":
      return { type: ev.status === "pending" ? "request.created" : "request.decided", ...ws };
    case "work-graduated":
      return { type: "work.graduated", ...ws };
    case "kb.changed":
      return { type: "kb.committed", ...ws };
    case "sweep_started":
    case "sweep_progress":
    case "sweep_finished":
      return { type: "kb.curated" };
    case "sweep_item":
      return { type: "kb.curated", ...ws };
    case "usage.summary":
      return { type: "usage.summary" };
    default: {
      const unmapped: never = ev;
      void unmapped;
      return { type: UNKNOWN_EVENT_TYPE };
    }
  }
}

/**
 * Per-scope rule as one pure function: may `scope` see an event of `type` (group = text before the first dot)? Rows come from the
 * protocol's EVENT_SCOPE_ALLOW (owner-approved rows; the machine row has no `presence` group). Default deny for a null scope, an unknown kind or an unknown group.
 */
function scopeAllows(scope: EventScope | null, type: string): boolean {
  return scope ? (EVENT_SCOPE_ALLOW[scope.kind]?.includes(type.split(".")[0]!) ?? false) : false;
}

/** A message request is between its sender and the owner, and no wolf follows it: no wolf stream hears of it. */
function isOfMessageRequest(ev: BusEvent): boolean {
  if (ev.type === "work-request-changed") return ev.kind === "message";
  return (ev.type === "request.created" || ev.type === "request.decided") && isV1(ev) && (ev.data as { kind?: string }).kind === "message";
}

/** Does this subscriber's view let `ev` through? `resync` always does. Pack-wide events pass workspace bounds and filters. */
function eventPasses(view: EventView, ev: BusEvent): boolean {
  const v = legacyEventView(ev);
  if (!v) return true;
  if (!scopeAllows(view.scope, v.type)) return false;
  if (view.scope?.kind === "wolf" && isOfMessageRequest(ev)) return false;
  const packWide = v.workspace === undefined && PACK_WIDE_TYPES.has(v.type);
  const bound = view.scope?.workspaces;
  if (bound && !packWide && (v.workspace === undefined || !bound.includes(v.workspace))) return false;
  return matchesEventFilter(packWide ? { ...view.filter, workspace: undefined } : view.filter, v);
}

interface Sub {
  res: ServerResponse;
  send(ev: BusEvent): void;
}

export interface EventBusOptions {
  bufferSize?: number;
  maxStreams?: number;
  /** Resolves a work item id to its domain for `work.changed` (undefined when unknown, e.g. deleted). Called once per batch. */
  domainOf?: (ids: string[]) => Map<string, string>;
  /** F7-7: the CURRENT revision of each item, read after the write landed (typed `work.created` / `work.updated` / `work.record-appended` carry it). */
  workInfo?: (ids: string[]) => Map<string, { revision: string; stage: string }>;
  /** Stage of every item before the first write, so a first `work.stage-changed` after boot has a right `from`. */
  initialStages?: Map<string, string>;
  /** Who caused the write being announced (the request's token); the hub itself when absent. */
  actorNow?: () => EventActor | undefined;
  /** Window for `graph.changed` coalescing, per kind (default 1000 ms). */
  graphCoalesceMs?: number;
  /** Window for `needs-you.changed` coalescing (default 500 ms, trailing). */
  needsYouCoalesceMs?: number;
  onNeedsYouChanged?: () => void;
  /** Window for `thread.changed` coalescing per thread (default 500 ms, trailing). */
  threadChangedCoalesceMs?: number;
}
const DEFAULT_NEEDS_YOU_COALESCE_MS = 500;

/** Ledger events that change item fields without a typed event of their own: announced as one `work.updated`. */
const FIELD_EVENTS: ReadonlySet<string> = new Set([
  "work.criteria",
  "work.area",
  "work.retitled",
  "work.linked",
  "work.unlinked",
  "work.summarized",
  "work.scheduled",
  "work.standing",
  "work.loop",
  "work.loop-model",
  "work.moved",
  "work.noted",
]);
const SYSTEM_ACTOR: EventActor = { kind: "system", id: "hub" };

export function createEventBus(opts: EventBusOptions = {}) {
  const boot = randomBytes(4).toString("hex");
  const cap = Math.max(1, Math.floor(opts.bufferSize ?? DEFAULT_EVENT_BUFFER));
  const maxStreams = Math.max(1, Math.floor(opts.maxStreams ?? DEFAULT_MAX_EVENT_STREAMS));
  let seq = 0;
  /** Events fanned out to live streams only: no sequence, no replay entry, no `id:` line (presence.load at 1 Hz must not evict real events). */
  const ephemeral = new WeakSet<object>();
  const EPHEMERAL_TYPES: ReadonlySet<string> = new Set(["presence.load"]);
  const buffer: BusEvent[] = [];
  const subs = new Set<Sub>();
  let closed = false;
  /** SSE frames built once per event and written to every stream; weak so nothing outlives the event. */
  const frames = new WeakMap<object, string>();
  const hubFrames = new WeakMap<object, string>();
  /** Highest seq at the last lost ledger diff: a cursor at or below it (same boot) may have missed events, so it must resync. */
  let gapSeq = -1;

  /** Deliver to every subscriber; one that throws loses its stream, never the others (and never the sequence). */
  const fanOut = (ev: BusEvent) => {
    for (const s of [...subs]) {
      try {
        s.send(ev);
      } catch (e) {
        console.error("hubd: event subscriber failed, dropping its stream:", e);
        subs.delete(s);
        s.res.destroy();
      }
    }
  };

  const emit = (draft: HubEventDraft): HubEvent => {
    const ev = { ...draft, id: ++seq, at: new Date().toISOString() } as HubEvent;
    buffer.push(ev);
    if (buffer.length > cap) buffer.shift();
    fanOut(ev);
    return ev;
  };
  /** Validate `data` against the v1 schema for `type`, then mint. A bad payload is logged and dropped: an emit never throws into a write path. */
  const mintV1 = (type: V1EventType, data: unknown, actor: EventActor, workspace?: string): V1BusEvent | undefined => {
    try {
      const at = new Date().toISOString();
      const probe = V1_EVENT_SCHEMAS[type].safeParse({ id: "0:0", type, at, ...(workspace ? { workspace } : {}), actor, data });
      if (!probe.success) {
        console.error(`hubd: dropped ${type} event with an invalid payload: ${probe.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
        return undefined;
      }
      const eph = EPHEMERAL_TYPES.has(type);
      const ev: V1BusEvent = { type, id: eph ? seq : ++seq, at, ...(workspace ? { workspace } : {}), actor, data: probe.data.data };
      if (eph) ephemeral.add(ev);
      else {
        buffer.push(ev);
        if (buffer.length > cap) buffer.shift();
      }
      fanOut(ev);
      return ev;
    } catch (e) {
      console.error(`hubd: could not emit ${type}:`, e);
      return undefined;
    }
  };
  /**
   * `needs-you.changed` is a hint to refetch, so a burst (an agent raising cards, a wolf flapping online and offline, a request and its sibling
   * activity record) is sent as ONE event, trailing, at most once per window. Every other type is minted at once.
   */
  let needsYouTimer: NodeJS.Timeout | undefined;
  const needsYouMs = Math.max(0, opts.needsYouCoalesceMs ?? DEFAULT_NEEDS_YOU_COALESCE_MS);
  const threadChangedMs = Math.max(0, opts.threadChangedCoalesceMs ?? 500);
  const threadTimers = new Map<string, NodeJS.Timeout>();
  const emitV1 = (type: V1EventType, data: unknown, actor: EventActor, workspace?: string): V1BusEvent | undefined => {
    if (type === "thread.changed") {
      const d = data as { wolf: string; threadId: string };
      const key = `${d.wolf}\u0000${d.threadId}`;
      if (closed || threadTimers.has(key)) return undefined;
      const t = setTimeout(() => {
        threadTimers.delete(key);
        if (!closed) mintV1("thread.changed", data, SYSTEM_ACTOR);
      }, threadChangedMs);
      t.unref();
      threadTimers.set(key, t);
      return undefined;
    }
    if (type !== "needs-you.changed") return mintV1(type, data, actor, workspace);
    if (closed || needsYouTimer) return undefined;
    needsYouTimer = setTimeout(() => {
      needsYouTimer = undefined;
      if (closed) return;
      mintV1("needs-you.changed", {}, SYSTEM_ACTOR);
      opts.onNeedsYouChanged?.();
    }, needsYouMs);
    needsYouTimer.unref();
    return undefined;
  };
  /** Item -> last known stage, to give `work.stage-changed` its `from` (the ledger line only carries `to`). */
  const stages = new Map<string, string>(opts.initialStages ?? []);
  /** One typed event per change in a landed batch; field-only lines collapse to one `work.updated` per item. */
  const typedWork = (events: LedgerEvent[], domains: Map<string, string>): void => {
    try {
      const actor = opts.actorNow?.() ?? SYSTEM_ACTOR;
      const ws = (e: LedgerEvent) => (typeof e.domain === "string" ? e.domain : domains.get(e.id));
      const info = opts.workInfo?.([...new Set(events.map((e) => e.id))]) ?? new Map<string, { revision: string; stage: string }>();
      const updated = new Set<string>();
      for (const e of events) {
        const d = ws(e);
        const rev = info.get(e.id)?.revision;
        switch (e.type) {
          case "work.created":
            // A create line without a stage takes the default: read from the item unless a stage line follows in the same batch.
            const st =
              typeof e.stage === "string" ? e.stage : events.some((x) => x.id === e.id && x.type === "work.staged") ? undefined : info.get(e.id)?.stage;
            if (st) stages.set(e.id, st);
            if (rev) emitV1("work.created", { itemId: e.id, revision: rev }, actor, d);
            break;
          case "work.staged": {
            const to = String(e.to);
            if (to === "archived") {
              emitV1("work.archived", { itemId: e.id }, actor, d);
              break;
            }
            const prior = stages.get(e.id); // undefined: the bus never saw the item, so it was not known to be done
            const from = prior ?? to;
            stages.set(e.id, to);
            emitV1("work.stage-changed", { itemId: e.id, from, to }, actor, d);
            if (isDoneStage(to) && !(prior !== undefined && isDoneStage(prior))) emitV1("work.done", { itemId: e.id, stage: to }, actor, d); // F9d: reaching done, once (decision 0087)
            break;
          }
          case "work.assigned":
            emitV1("work.assigned", { itemId: e.id, assignee: typeof e.assignee === "string" ? e.assignee : null }, actor, d);
            break;
          case "work.archived":
            emitV1("work.archived", { itemId: e.id }, actor, d);
            break;
          case "work.deleted":
            stages.delete(e.id);
            emitV1("work.deleted", { itemId: e.id }, actor, d);
            break;
          case "work.content":
            // A content write's ledger trace (F7-4): Record lines make a record-appended event whose entry id is the item revision they produced; body and section edits are an update.
            if (!rev) break;
            if (e.what === "record") emitV1("work.record-appended", { itemId: e.id, entryId: rev }, actor, d);
            else if (!updated.has(e.id)) {
              updated.add(e.id);
              emitV1("work.updated", { itemId: e.id, revision: rev }, actor, d);
            }
            break;
          default:
            if (FIELD_EVENTS.has(e.type) && rev && !updated.has(e.id)) {
              updated.add(e.id);
              emitV1("work.updated", { itemId: e.id, revision: rev }, actor, d);
            }
        }
      }
    } catch (err) {
      console.error("hubd: could not emit typed work events:", err);
    }
  };
  // graph.changed: leading edge per kind, then one merged trailing event for kinds that changed again inside the window.
  const coalesceMs = Math.max(0, opts.graphCoalesceMs ?? DEFAULT_GRAPH_COALESCE_MS);
  const lastGraph = new Map<string, number>();
  const pendingGraph = new Set<PackGraphNodeKind>();
  let graphTimer: NodeJS.Timeout | undefined;
  let graphRevision = 0;
  const sendGraph = (kinds: PackGraphNodeKind[]): void => {
    const t = Date.now();
    for (const k of kinds) lastGraph.set(k, t);
    emitV1("graph.changed", { kinds, revision: ++graphRevision }, { kind: "system", id: "hub" });
  };
  /** Milliseconds until the first pending kind's window ends (>0), or undefined when nothing is pending. */
  const armGraphTimer = (): void => {
    if (closed || graphTimer || pendingGraph.size === 0) return;
    const t = Date.now();
    const wait = Math.min(...[...pendingGraph].map((k) => (lastGraph.get(k) ?? -Infinity) + coalesceMs - t));
    graphTimer = setTimeout(flushGraph, Math.max(1, wait));
    graphTimer.unref();
  };
  /** Send the pending kinds whose own window has ended; the rest wait for their own turn. */
  const flushGraph = (): void => {
    graphTimer = undefined;
    if (closed || pendingGraph.size === 0) return;
    const t = Date.now();
    const due = [...pendingGraph].filter((k) => (lastGraph.get(k) ?? -Infinity) + coalesceMs - t <= 0);
    for (const k of due) pendingGraph.delete(k);
    if (due.length) sendGraph(due);
    armGraphTimer();
  };
  const resyncEvent = (): HubEvent => ({ type: "resync", id: seq, at: new Date().toISOString() });

  return {
    boot,
    emit,
    emitV1,
    get streamCount(): number {
      return subs.size;
    },
    workAppended(events: LedgerEvent[]): void {
      const domains = opts.domainOf?.(events.map((e) => e.id)) ?? new Map<string, string>();
      for (const e of events) {
        const d = typeof e.domain === "string" ? e.domain : domains.get(e.id);
        emit({ type: "work.changed", itemId: e.id, event: e.type, ...(d ? { domain: d } : {}) });
      }
      typedWork(events, domains);
    },
    /** F7-7: a request was filed (`request.created`; a graduate request also `work.graduation-requested`). */
    requestFiled(r: { id: string; workId?: string; kind: string; preview?: unknown }, domain?: string): void {
      const actor = opts.actorNow?.() ?? SYSTEM_ACTOR;
      emitV1("request.created", { requestId: r.id, ...(r.workId ? { itemId: r.workId } : {}), kind: r.kind }, actor, domain);
      emitV1("needs-you.changed", {}, SYSTEM_ACTOR); // a request (conflict cards too) is waiting: consoles refetch GET /v1/needs-you
      // `previewId`: the stored preview is the request's own, so its id is the request id until F7-9 makes previews jobs.
      if (r.kind === "graduate" && r.workId)
        emitV1(
          "work.graduation-requested",
          { itemId: r.workId, requestId: r.id, previewId: (r.preview as { previewId?: string } | null | undefined)?.previewId ?? r.id },
          actor,
          domain,
        );
    },
    needsYouChanged(): void {
      emitV1("needs-you.changed", {}, SYSTEM_ACTOR);
    },
    /** F7-7: a request was approved or rejected. */
    requestDecided(r: { id: string; workId?: string; kind: string; status: string }, domain?: string): void {
      if (r.status !== "approved" && r.status !== "rejected") return;
      emitV1(
        "request.decided",
        { requestId: r.id, ...(r.workId ? { itemId: r.workId } : {}), kind: r.kind, decision: r.status },
        opts.actorNow?.() ?? SYSTEM_ACTOR,
        domain,
      );
      emitV1("needs-you.changed", {}, SYSTEM_ACTOR);
    },
    /** work-wolfpack-7RBM8p3: a graduation preview job finished or failed; consoles refetch the status instead of polling. */
    graduationUpdated(g: { itemId: string; status: "preview_ready" | "error" }, domain?: string): void {
      emitV1("work.graduation-updated", { itemId: g.itemId, status: g.status }, SYSTEM_ACTOR, domain);
    },
    /** F7-7: the item graduated (approved request or direct). `date` is the UTC day, `contributionIds` the den topic ids sent. */
    workGraduated(g: { itemId: string; contributionIds: string[] }, domain?: string): void {
      emitV1(
        "work.graduated",
        { itemId: g.itemId, date: new Date().toISOString().slice(0, 10), contributionIds: g.contributionIds },
        opts.actorNow?.() ?? SYSTEM_ACTOR,
        domain,
      );
    },
    /** The ledger diff for a write could not be taken: tell every live client to refetch (not buffered, no sequence minted). */
    broadcastResync(): void {
      // Mint a sequence for the gap marker so the resync's own id sits AFTER the gap: a client that stores it as Last-Event-ID
      // is past the loss (cursor > gapSeq) and does not get resynced again on its next reconnect.
      gapSeq = seq++;
      fanOut(resyncEvent());
    },
    /** Graph structure changed for these node kinds (never presence/liveness). Coalesced per kind; never throws. */
    graphChanged(kinds: PackGraphNodeKind[]): void {
      if (closed) return;
      const t = Date.now();
      const now: PackGraphNodeKind[] = [];
      for (const k of kinds) {
        if ((lastGraph.get(k) ?? -Infinity) + coalesceMs - t <= 0) now.push(k);
        else pendingGraph.add(k);
      }
      if (now.length) sendGraph(now);
      armGraphTimer();
    },
    /** Called by the KB commit path (later ticket). */
    emitKbChanged(entryIds: string[], domain?: string): void {
      emit({ type: "kb.changed", entryIds, ...(domain ? { domain } : {}) });
    },
    /**
     * Attach an SSE response. `cursor`: raw Last-Event-ID / ?from= value (undefined = live only). Throws `busy` (409, retryable;
     * the protocol has no 429) before writing anything when the stream cap is reached.
     */
    attach(res: ServerResponse, cursor: string | undefined, activity?: ActivityFeed, view?: EventView): void {
      if (closed) throw new HubError("busy", "hub is shutting down; retry against the restarted hub");
      if (subs.size >= maxStreams) throw new HubError("busy", `too many open event streams (limit ${maxStreams}); retry later`);
      let from: number | "stale" | undefined;
      if (cursor) {
        const m = /^([0-9a-f]+):(\d+)$/.exec(cursor);
        from = m && m[1] === boot ? Number(m[2]) : "stale";
      }
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
      /** Highest seq this filtered stream skipped since its last written frame (0 = none); the keepalive tick turns it into an id-only frame. */
      let skipped = 0;
      const send = (ev: BusEvent) => {
        const eph = ephemeral.has(ev);
        if (view && !eventPasses(view, ev)) {
          if (!eph) skipped = Math.max(skipped, ev.id); // filtered out: nothing written; cursor continuity is the global seq
          return;
        }
        if (res.destroyed || res.writableEnded) return;
        if (res.writableLength > MAX_WRITABLE) return void res.destroy(); // a client that stopped reading
        let frame = hubFrames.get(ev);
        if (frame === undefined) {
          const wire = isV1(ev) ? { ...ev, id: `${boot}:${ev.id}` } : ev; // v1 frames carry the full envelope (06 §4)
          frame = `${eph ? "" : `id: ${boot}:${ev.id}\n`}data: ${JSON.stringify(wire)}\n\n`;
          hubFrames.set(ev, frame);
        }
        if (!eph) skipped = 0; // this frame's id supersedes every earlier skip
        res.write(frame);
      };
      if (from !== undefined) {
        const cur = from;
        const first = buffer[0]?.id;
        if (cur === "stale" || cur <= gapSeq || cur > seq || (first === undefined ? cur < seq : cur < first - 1)) send(resyncEvent());
        else for (const e of buffer) if (e.id > cur) send(e);
      }
      const sub: Sub = { res, send };
      // Subscribed in the same tick as the replay was written: no event falls between.
      subs.add(sub);
      res.write(from === undefined ? `: connected\nid: ${boot}:${seq}\n\n` : ": connected\n\n");
      let unsubActivity: () => void = () => {};
      if (activity) {
        // Activity is lossy and unsequenced: no `id:` line (the Last-Event-ID cursor is untouched) and no replay; a client that
        // missed frames refetches the presence snapshot. A backed-up stream is told to resync and closed, never buffered.
        unsubActivity = activity.bus.subscribe(activity.pack, (ev: ActivityEvent) => {
          if (res.destroyed || res.writableEnded) return;
          if (res.writableLength > ACTIVITY_MAX_BACKLOG_BYTES) {
            subs.delete(sub);
            unsubActivity();
            try {
              res.end(`id: ${boot}:${seq}\ndata: ${JSON.stringify(resyncEvent())}\n\n`);
            } catch {
              res.destroy();
            }
            return;
          }
          // One serialization per event, shared by every stream (the bus hands every subscriber the same object).
          let frame = frames.get(ev);
          if (frame === undefined) {
            frame = `data: ${JSON.stringify({ type: PACK_ACTIVITY_EVENT_TYPE, at: new Date().toISOString(), event: ev })}\n\n`;
            frames.set(ev, frame);
          }
          res.write(frame);
        });
      }
      const ka = setInterval(() => {
        if (res.destroyed || res.writableEnded) return gone();
        // Id-only frame (no data; the SSE spec still sets the last event ID): a client quiet for its filter keeps an advancing cursor,
        // so reconnecting after the buffer rolled past its last delivered frame does not resync.
        if (skipped > 0) {
          res.write(`id: ${boot}:${skipped}\n\n`);
          skipped = 0;
        }
        res.write(": ka\n\n");
      }, KEEPALIVE_MS);
      ka.unref();
      function gone() {
        clearInterval(ka);
        unsubActivity();
        subs.delete(sub);
      }
      res.once("close", gone);
    },
    /** End every open stream (shutdown). */
    closeAll(): void {
      closed = true;
      if (graphTimer) clearTimeout(graphTimer);
      graphTimer = undefined;
      if (needsYouTimer) clearTimeout(needsYouTimer);
      needsYouTimer = undefined;
      pendingGraph.clear();
      for (const s of [...subs]) s.res.end();
      subs.clear();
    },
  };
}
export type EventBus = ReturnType<typeof createEventBus>;
