// The one event connection of the console (13-console.md §2), fanned out by topic. Framework-free.
// The SDK's `api.events.stream` already reconnects with Last-Event-ID and backs off, and the browser client re-pairs on a 401 (drops the
// token, fires onRepair). This core adds fan-out by topic, the topic filter (`types` query of GET /v1/events: a comma list of exact
// types or `group.*`), `resync` delivery, a fresh reopen (no cursor, then resync) when the wanted topics change, and a reopen with backoff
// from the last id when the stream throws (a 401 or other non-retryable 4xx pauses until `resume()`).

/** One event as the hub sends it. `resync` means "the cursor was lost, re-read". */
export interface HubFrameEvent {
  type: string;
  [k: string]: unknown;
}

export interface OpenArgs {
  /** Value for the `types` query. */
  types: string;
  /** Ask for the live `pack.activity` frames too (`activity=1`); true while any consumer is subscribed to that topic. With no other topic, `types` is the one cheap type (an absent query would stream every event). */
  activity: boolean;
  lastEventId?: string;
  signal: AbortSignal;
  /** The stream calls this with the id of every frame as it arrives. */
  onEventId: (id: string) => void;
}
/** Opens the stream. In the app: `(a) => api.events.stream({ query: { types: a.types } }, { signal: a.signal, lastEventId: a.lastEventId, onEventId: a.onEventId })`. */
export type OpenStream = (args: OpenArgs) => AsyncIterable<unknown>;

/** Topic to the hub event types that carry it. */
export type TopicTypes = Readonly<Record<string, readonly string[]>>;

/** Topics with no v1 event yet. They map to no types and are never sent in the `types` query (a name the hub does not know fails `EventsQuerySchema`). */
export const NOT_YET_EMITTED: ReadonlySet<string> = new Set([
  // The live pack map frame `{type:"pack.activity"}` (packages/protocol/src/activity.ts) is a hub frame outside the v1 types. wolf.state-changed and
  // presence.changed say who is online, not what a wolf is doing, so they are no stand-in. F11 adds the v1 activity event.
  "pack.activity",
  // No v1 memory event yet (the legacy observation_captured... names are not v1 types).
  "memory.observations",
]);

/**
 * v1 event types (or `group.*`) per topic, as `GET /v1/events?types=` accepts them (`EventsQuerySchema`, packages/protocol/src/v1/events.ts).
 * A topic in NOT_YET_EMITTED maps to nothing until its event exists.
 */
export const DEFAULT_TOPIC_TYPES: TopicTypes = {
  "pack.activity": [],
  "pack.machines": ["machine.*", "presence.changed", "pack.revision"],
  // Live machine load (about 1 s per machine while a console watches). Its own topic: pack.machines re-reads the lists on every event.
  "pack.load": ["presence.load"],
  "workspace.instructions": ["workspace.instructions-changed"],
  "pack.skills": ["pack.skills-changed"],
  "graph.changed": ["graph.changed"],
  "updates.status": ["update.*", "presence.changed"],
  "thread.events": ["thread.*"],
  "work.items": ["work.*", "request.*"],
  // Shell level (the needs-you bell): not a system's topic, so the runtime always allows it (shared/app/runtime.ts).
  // The hub emits needs-you.changed alongside every request.created/decided, so request.* is not asked for here.
  "needs-you": ["needs-you.changed"],
  "kb.changed": ["kb.*"],
  // Wolf-to-wolf messages (the Messages page). Gated: a hub without the type refuses it (capabilities.ts).
  messages: ["message.*"],
  "memory.observations": [],
};

export interface EventHubOptions {
  open: OpenStream;
  topicTypes?: TopicTypes;
  /** Wait before reopening a stream that ended cleanly: doubles per repeat up to retryMaxMs. Default 500. */
  retryBaseMs?: number;
  /** Default 10000. */
  retryMaxMs?: number;
  /** The stream failed. A 401 or any other non-retryable 4xx pauses the connection until `resume()`; any other error reopens with backoff from the last id. */
  onError?: (e: unknown) => void;
}

export interface Subscription {
  /** Called on `resync`: re-read what this topic shows. */
  onResync?: () => void;
}

export interface EventHub {
  /** Subscribes a handler to a topic. Opens the connection when this is the first wanted topic. Returns the unsubscribe. */
  subscribe(topic: string, handler: (event: HubFrameEvent) => void, opts?: Subscription): () => void;
  /** Called once per `resync`, whatever the topics. */
  onResync(fn: () => void): () => void;
  /** Restricts the topics asked of the hub (the result of enabledTopics). `null` lifts the restriction (start state). */
  setAllowedTopics(topics: ReadonlySet<string> | null): void;
  /** Reopens a connection paused by a 401 (call it once the token is back, e.g. after a pair). */
  resume(): void;
  /** The id of the last frame seen. */
  lastEventId(): string | undefined;
  /** The topics the connection currently asks for. */
  activeTopics(): string[];
  close(): void;
}

import { GATED_TYPES, onSupportChange, setTypeSupported, typeSupported } from "./capabilities";

const ACTIVITY_TOPIC = "pack.activity";
/** The `types` asked when only activity frames are wanted: absent types means every event type to the hub, so ask for the rarest cheap one. */
const ACTIVITY_ONLY_TYPES = "pack.revision";

/** A failure no retry fixes: a 401 or any other 4xx except timeout / too-early / rate-limit. Network errors, timeouts and 5xx are retried. */
const isFatalError = (e: unknown): boolean => {
  const x = e as { status?: unknown; code?: unknown } | null;
  if (x?.code === "unauthenticated") return true;
  const st = x?.status;
  return typeof st === "number" && st >= 400 && st < 500 && st !== 408 && st !== 425 && st !== 429;
};

const matches = (pattern: string, type: string): boolean => (pattern.endsWith(".*") ? type.startsWith(pattern.slice(0, -1)) : pattern === type);

export function createEventHub(opts: EventHubOptions): EventHub {
  const allTopicTypes = opts.topicTypes ?? DEFAULT_TOPIC_TYPES;
  /** Topic types minus the gated ones the hub is not known to support (an old hub answers 400 to an unknown type). */
  const topicTypes: TopicTypes = new Proxy(allTopicTypes, { get: (t, k) => (typeof k === "string" ? t[k]?.filter(typeSupported) : undefined) });
  const retryBase = opts.retryBaseMs ?? 500;
  const retryMax = opts.retryMaxMs ?? 10_000;
  type Entry = { handler: (e: HubFrameEvent) => void; opts: Subscription };
  const subs = new Map<string, Set<Entry>>();
  const resyncFns = new Set<() => void>();
  let allowed: ReadonlySet<string> | null = null;
  let last: string | undefined;
  let closed = false;
  let paused = false;
  /** Set when the stream closed because the topics changed, so the next open tells subscribers to re-read. */
  let stale = false;
  let running: { key: string; types: string; activity: boolean; topics: string[]; ctl: AbortController } | undefined;

  const wanted = (): string[] =>
    [...subs.keys()]
      .filter((t) => (subs.get(t)?.size ?? 0) > 0 && (allowed === null || allowed.has(t)) && ((topicTypes[t]?.length ?? 0) > 0 || t === ACTIVITY_TOPIC))
      .sort();
  const typesOf = (topics: string[]): string => {
    const types = [...new Set(topics.flatMap((t) => topicTypes[t] ?? []))].sort().join(",");
    return types === "" && topics.includes(ACTIVITY_TOPIC) ? ACTIVITY_ONLY_TYPES : types;
  };

  function dispatch(ev: HubFrameEvent, topics: string[]): void {
    if (ev.type === "stream.resync" || ev.type === "resync") {
      for (const fn of [...resyncFns]) fn();
      for (const t of topics) for (const s of [...(subs.get(t) ?? [])]) s.opts.onResync?.();
      return;
    }
    if (ev.type === ACTIVITY_TOPIC) {
      for (const s of [...(subs.get(ACTIVITY_TOPIC) ?? [])]) if (topics.includes(ACTIVITY_TOPIC)) s.handler(ev);
      return;
    }
    for (const t of topics) {
      if (!topicTypes[t]?.some((p) => matches(p, ev.type))) continue;
      for (const s of [...(subs.get(t) ?? [])]) s.handler(ev);
    }
  }

  async function run(cur: NonNullable<typeof running>): Promise<void> {
    let repeats = 0;
    while (!cur.ctl.signal.aborted) {
      try {
        const stream = opts.open({
          types: cur.types,
          activity: cur.activity,
          ...(last !== undefined ? { lastEventId: last } : {}),
          signal: cur.ctl.signal,
          onEventId: (id) => {
            last = id;
          },
        });
        for await (const raw of stream) {
          repeats = 0;
          if (cur.ctl.signal.aborted) return;
          if (raw && typeof raw === "object" && typeof (raw as { type?: unknown }).type === "string") dispatch(raw as HubFrameEvent, cur.topics);
        }
      } catch (e) {
        if (cur.ctl.signal.aborted) return;
        opts.onError?.(e);
        // A 400 with optional types asked: this hub does not know one of them. Drop them; each is asked again once a feature proves it.
        const optional = cur.types.split(",").filter((t) => GATED_TYPES.has(t));
        if (optional.length > 0 && (e as { status?: unknown } | null)?.status === 400) {
          for (const t of optional) setTypeSupported(t, false);
          return;
        }
        if (isFatalError(e)) {
          paused = true;
          if (running === cur) running = undefined;
          return;
        }
      }
      if (cur.ctl.signal.aborted) return;
      repeats++;
      await new Promise<void>((done) => {
        const t = setTimeout(done, Math.min(retryMax, retryBase * 2 ** (repeats - 1)));
        cur.ctl.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            done();
          },
          { once: true },
        );
      });
    }
  }

  function reconcile(): void {
    if (closed) return;
    const topics = wanted();
    const types = typesOf(topics);
    const activity = topics.includes(ACTIVITY_TOPIC);
    const key = activity ? `${types}|activity` : types;
    if (running && running.key === key) {
      running.topics = topics;
      return;
    }
    const changed = running !== undefined;
    // Only the activity flag flipped (the event types are the same): the hub's replay buffer holds every event of those types, so the new
    // connection resumes from the cursor and nobody re-reads. Activity frames themselves are live only; a consumer seeds from the presence snapshot.
    const cursorKept = changed && running!.types === types;
    if (changed) {
      running!.ctl.abort();
      running = undefined;
      // Other topic changes must not replay from a cursor of the old set: start fresh and have subscribers re-read.
      if (!cursorKept) {
        last = undefined;
        stale = true;
      }
    }
    if (topics.length === 0) {
      last = undefined;
      return;
    }
    if (paused) return;
    const cur = { key, types, activity, topics, ctl: new AbortController() };
    running = cur;
    void run(cur);
    if (stale) {
      stale = false;
      dispatch({ type: "resync" }, topics);
    }
  }

  const offSupport = onSupportChange(reconcile);

  return {
    subscribe(topic, handler, o = {}) {
      const entry: Entry = { handler, opts: o };
      let set = subs.get(topic);
      if (!set) subs.set(topic, (set = new Set()));
      set.add(entry);
      reconcile();
      return () => {
        subs.get(topic)?.delete(entry);
        reconcile();
      };
    },
    onResync(fn) {
      resyncFns.add(fn);
      return () => {
        resyncFns.delete(fn);
      };
    },
    setAllowedTopics(t) {
      allowed = t;
      reconcile();
    },
    resume() {
      paused = false;
      reconcile();
    },
    lastEventId: () => last,
    activeTopics: () => (running ? [...running.topics] : []),
    close() {
      closed = true;
      offSupport();
      running?.ctl.abort();
      running = undefined;
    },
  };
}
