/**
 * POST /v1/activity core: per-token rate limit, actor ownership checks, pack stamping, then publish on the bus.
 * Never throws for bad input (it counts a drop) and never lets a bus/presence failure escape.
 */
import {
  isPersistedActivityVerb,
  parseActivityBatch,
  parseActivityEvent,
  type ActivityEvent,
  type ActivityIngestResponse,
  type ActivityRecord,
} from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import type { ActivityBus } from "./bus.js";
import type { ActorPresence } from "./actor-presence.js";
import type { ActivityStatsStore } from "./stats.js";
import { eventToRecord, type ActivityStore } from "./store.js";

export const ACTIVITY_BODY_LIMIT = 64 * 1024;
const DEFAULT_RATE_PER_SEC = 20;
const DEFAULT_BURST = 100;
/** Rate-limit buckets kept (one per token). When full, the oldest-inserted bucket is evicted: that token simply restarts with a full burst. 10k tokens is far beyond any real pack, so eviction is a memory bound, not a limiter. */
const MAX_BUCKETS = 10_000;

/** Who is publishing: a worker token (its host), or any other device token (console / browser: owner events only). */
export interface Publisher {
  tokenId: string;
  hostId?: string;
  worker: boolean;
}

export interface IngestOptions {
  bus: ActivityBus;
  presence: ActorPresence;
  /** Optional per-wolf counters. */
  stats?: ActivityStatsStore;
  /** Where persisted verbs are appended BEFORE they are published (write, then fan out). Unset: nothing is persisted. */
  store?: ActivityStore;
  /** The hub's pack id: every accepted event is stamped with it, whatever the client sent. */
  pack: string;
  /** Is `wolf` an active wolf registered on `hostId`? */
  wolfOnHost: (wolf: string, hostId: string) => boolean;
  /** May a worker on `hostId` name `domain` (do its active wolves subscribe to it)? A worker event's `domain` / `target.domain` it may not name is cleared. Unset: no check. */
  domainReadable?: (domain: string, hostId: string) => boolean;
  /** Called once per newly stored record, after the append (not for a replayed id or a failed write). Must not throw. */
  onRecorded?: (record: ActivityRecord) => void;
  /** Called for every accepted event (stored or transient), after presence took it. Must not throw. */
  onEvent?: (ev: ActivityEvent) => void;
  /** A kb_search result tally (kb-read with `hits`): goes only here, never to presence, onEvent, the store or the bus. */
  onKbSearch?: (ev: ActivityEvent) => void;
  now?: () => number;
  ratePerSec?: number;
  burst?: number;
}

export function createActivityIngest(o: IngestOptions) {
  const now = o.now ?? Date.now;
  const rate = o.ratePerSec ?? DEFAULT_RATE_PER_SEC;
  const burst = o.burst ?? DEFAULT_BURST;
  const bus = o.bus; // the hub passes a guardBus-wrapped bus: publish never throws
  const buckets = new Map<string, { tokens: number; at: number }>();
  /** Ids already shown live whose append failed: a retry persists the row but is not shown a second time. Bounded; oldest forgotten first. */
  const shownUnstored = new Set<string>();

  /** A worker may only name domains its host subscribes to: clear any other (the event itself is kept). */
  const scrub = (ev: ActivityEvent, who: Publisher): ActivityEvent => {
    if (!who.worker || !o.domainReadable) return ev;
    const ok = (d: string | undefined): boolean => d === undefined || (who.hostId !== undefined && o.domainReadable!(d, who.hostId));
    if (ok(ev.domain) && ok(ev.target?.domain) && !(ev.target?.kind === "domain" && !ok(ev.target.id))) return ev;
    const { domain, target, ...rest } = ev;
    const out: ActivityEvent = { ...rest };
    if (ok(domain) && domain) out.domain = domain;
    if (target && !(target.kind === "domain" && !ok(target.id))) {
      const { domain: td, ...t } = target;
      out.target = ok(td) && td ? { ...t, domain: td } : t;
    }
    return out;
  };

  /** Token bucket: how many of `want` events may pass now. */
  const take = (id: string, want: number): number => {
    const t = now();
    let b = buckets.get(id);
    if (!b) {
      b = { tokens: burst, at: t };
      if (buckets.size >= MAX_BUCKETS) buckets.delete(buckets.keys().next().value as string);
      buckets.set(id, b);
    }
    b.tokens = Math.min(burst, b.tokens + ((t - b.at) / 1000) * rate);
    b.at = t;
    const n = Math.min(want, Math.floor(b.tokens));
    b.tokens -= n;
    return n;
  };

  const allowed = (e: ActivityEvent, who: Publisher): boolean => {
    if (e.actor.kind === "owner") return !who.worker;
    // A worker token is per HOST, not per wolf, so it may speak for any sibling wolf registered on its own host. Accepted for now:
    // the host is one trust unit (its wolves share a machine and a token file); it can never speak for a wolf on another host.
    if (!who.worker || !who.hostId || !e.actor.wolf) return false;
    return o.wolfOnHost(e.actor.wolf, who.hostId);
  };

  return {
    ingest(who: Publisher, body: unknown): ActivityIngestResponse {
      const raw = (body as { events?: unknown } | null)?.events;
      // The hub owns `pack`: set it on every raw event BEFORE validation (wolfd sends "" because it does not know the pack name).
      const stamped = Array.isArray(raw) ? raw.map((x) => (x && typeof x === "object" ? { ...(x as object), pack: o.pack } : x)) : raw;
      const parsed = parseActivityBatch(stamped);
      if (!parsed.ok) throw new HubError("invalid_request", parsed.reason === "too-large" ? "too many events in one batch" : "events must be an array");
      const total = Array.isArray(raw) ? raw.length : 0;
      const stats = o.stats;
      if (stats && parsed.dropped > 0) {
        // Invalid events: charge the wolf they claim (bounded name), else the publishing host / token.
        for (const x of Array.isArray(stamped) ? stamped : []) {
          if (parseActivityEvent(x).ok) continue;
          const w = (x as { actor?: { wolf?: unknown } } | null)?.actor?.wolf;
          stats.reject(typeof w === "string" && w ? w : who.worker ? `host:${who.hostId ?? "?"}` : "owner", "invalid");
        }
      }
      const room = take(who.tokenId, parsed.events.length);
      let accepted = 0;
      for (const [i, raw0] of parsed.events.entries()) {
        const ev = scrub(raw0, who);
        const name = ev.actor.wolf ?? (who.worker ? `host:${who.hostId ?? "?"}` : "owner");
        if (i >= room) {
          stats?.add(name, "rateLimited");
          continue;
        }
        if (!allowed(ev, who)) {
          stats?.reject(name, "spoofed");
          continue;
        }
        stats?.add(name, "accepted");
        // A kb-read with `hits` is a search-result tally for the kb counters only: not presence, not thread activity, never persisted or broadcast.
        if (ev.verb === "kb-read" && ev.detail?.hits) {
          try {
            o.onKbSearch?.(ev);
          } catch {
            /* best effort */
          }
          accepted++;
          continue;
        }
        try {
          o.presence.set(ev);
          o.onEvent?.(ev);
        } catch {
          /* presence is best effort */
        }
        accepted++;
        if (o.store && isPersistedActivityVerb(ev.verb)) {
          // Write, then fan out: a crash between the two leaves the row on disk. A replayed id (outbox retry, hub restart) is stored once
          // and is not shown live a second time. A failing disk write is logged and the event is still shown live (best effort); its id is
          // remembered as shown, so the outbox retry persists the row (the store never saw the id) without showing it again.
          let skipLive = false;
          try {
            const rec = eventToRecord(ev);
            const r = o.store.append(rec);
            if (r === "duplicate") continue;
            if (r === "stored") {
              o.onRecorded?.(rec);
              skipLive = shownUnstored.delete(ev.id);
            }
          } catch (e) {
            console.error("hubd: activity store append failed:", (e as Error)?.message);
            if (shownUnstored.has(ev.id)) skipLive = true;
            else {
              shownUnstored.add(ev.id);
              if (shownUnstored.size > 1000) shownUnstored.delete(shownUnstored.values().next().value as string);
            }
          }
          if (skipLive) continue;
        }
        bus.publish(ev);
      }
      return { accepted, dropped: total - accepted };
    },
  };
}
