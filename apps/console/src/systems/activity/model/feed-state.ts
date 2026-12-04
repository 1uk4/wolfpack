import type { ActivityEvent, PresenceSnapshot } from "@wolfpack/protocol";
import { seedFeedFromSnapshot, type FeedEvent } from "../../../shared/activity-feed/feed";

/** The ring of live events behind the Activity feed; `formatFeed` turns it into lines. */
export interface FeedState {
	events: readonly FeedEvent[];
}

export type FeedAction =
	| { type: "event"; event: ActivityEvent; now: number }
	| { type: "seed"; snapshot: PresenceSnapshot; now: number }
	/** The hub lost the cursor: what the ring holds may be stale or gapped. Empty it; the presence snapshot reseeds it. */
	| { type: "resync" };

export const FEED_MAX = 200;
export const initialFeed: FeedState = { events: [] };

const cap = (events: readonly FeedEvent[]): readonly FeedEvent[] => (events.length > FEED_MAX ? events.slice(-FEED_MAX) : events);

export function reduceFeed(s: FeedState, a: FeedAction): FeedState {
	switch (a.type) {
		case "event": {
			const e = a.event;
			return { events: cap([...s.events, { id: e.id, at: a.now, ts: e.ts, verb: e.verb, actor: e.actor, target: e.target }]) };
		}
		case "seed": {
			// Seeds are back-dated by their age; live events that arrived before the snapshot did keep their place in time.
			const seeds = seedFeedFromSnapshot(a.snapshot, a.now);
			const known = new Set(s.events.map((e) => e.id));
			return { events: cap([...seeds.filter((e) => !known.has(e.id)), ...s.events].sort((x, y) => x.at - y.at)) };
		}
		case "resync":
			return initialFeed;
	}
}
