import type { ActivityEvent, PresenceSnapshot } from "@wolfpack/protocol";
import { seedFeedFromSnapshot, type FeedEvent } from "../../../shared/activity-feed/feed";
import { poolBars, poolSeed, type PoolBar } from "../../../shared/activity-feed/memory-tab";

/** The ring of live events behind the Activity feed; `formatFeed` turns it into lines. */
export interface FeedState {
  events: readonly FeedEvent[];
  /** The memory pipeline events (observe, consolidate, promote, curate-*) with arrival time: the Memory tab folds them into rows. */
  memory: readonly MemoryEvent[];
  /** Each wolf latest pool reading: the presence snapshot, then live memory-observe events. */
  pool: Readonly<Record<string, PoolBar>>;
}

export type FeedAction =
  | { type: "event"; event: ActivityEvent; now: number }
  | { type: "seed"; snapshot: PresenceSnapshot; now: number }
  /** The hub lost the cursor: what the ring holds may be stale or gapped. Empty it; the presence snapshot reseeds it. */
  | { type: "resync" };

export const FEED_MAX = 200;
export interface MemoryEvent {
  event: ActivityEvent;
  at: number;
}
const isMemoryVerb = (v: string) => v.startsWith("memory-") || v.startsWith("curate-");
export const initialFeed: FeedState = { events: [], memory: [], pool: {} };

const cap = (events: readonly FeedEvent[]): readonly FeedEvent[] => (events.length > FEED_MAX ? events.slice(-FEED_MAX) : events);

/** The live ring and what the Memory tab needs. */
export function reduceFeed(s: FeedState, a: FeedAction): FeedState {
  switch (a.type) {
    case "event": {
      const e = a.event;
      const memory = isMemoryVerb(e.verb) ? [...s.memory, { event: e, at: a.now }].slice(-FEED_MAX) : s.memory;
      return {
        events: cap([
          ...s.events,
          { id: e.id, at: a.now, ts: e.ts, verb: e.verb, actor: e.actor, target: e.target, ...(e.detail?.summary ? { summary: e.detail.summary } : {}) },
        ]),
        memory,
        pool: poolBars([{ event: e, at: a.now }], s.pool),
      };
    }
    case "seed": {
      // Seeds are back-dated by their age; live events that arrived before the snapshot did keep their place in time.
      const seeds = seedFeedFromSnapshot(a.snapshot, a.now);
      const known = new Set(s.events.map((e) => e.id));
      return {
        events: cap([...seeds.filter((e) => !known.has(e.id)), ...s.events].sort((x, y) => x.at - y.at)),
        memory: s.memory,
        pool: { ...s.pool, ...poolSeed(a.snapshot) },
      };
    }
    case "resync":
      return { ...initialFeed, pool: s.pool }; // the last known pool stays until the snapshot or a live observe replaces it
  }
}
