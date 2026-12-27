import { z } from "zod";
import { IsoSchema } from "../iso.js";
import { V1_EVENT_SCHEMAS } from "../../v1/events.js";
import { EventIdSchema } from "./thread-events.js";

// ------------------------------------------------------- hub events

/**
 * Hub-scoped pack events (`GET /v1/events`). `id` is minted by the hub (monotonic, positive) and is the SSE id (prefixed with the
 * hub's boot id on the wire: `<boot>:<id>`). `work.changed` fires per hub ledger event; `kb.changed` per KB commit (entry ids);
 * `resync`: the cursor is too old, refetch.
 */
const hubBase = z.object({ id: EventIdSchema, at: IsoSchema });
/** `domain`: the item's domain when the hub could fold it (absent for a deleted item). */
export const HubWorkChangedEventSchema = hubBase.extend({
  type: z.literal("work.changed"),
  itemId: z.string(),
  event: z.string(),
  domain: z.string().optional(),
});
/** An approval request was filed, approved or rejected (`status` is the new state). */
export const HubWorkRequestChangedEventSchema = hubBase.extend({
  type: z.literal("work-request-changed"),
  requestId: z.string(),
  /** Absent for a `message` request. */
  itemId: z.string().optional(),
  kind: z.enum(["graduate", "archive", "reassign", "conflict", "message"]),
  status: z.enum(["pending", "approved", "rejected"]),
  domain: z.string().optional(),
});
/**
 * An item was graduated straight by the owner (`POST /v1/work/:id/graduate-direct`: a card pick, the Graduate button). There is no
 * approval request, so this is NOT a `work-request-changed`. wolfd follows it to close the feature threads and unbind the item;
 * `domain` is the item's domain, `via` where the owner approved. Also emitted when a retry resumed a half-finished archive.
 */
export const HubWorkGraduatedEventSchema = hubBase.extend({
  type: z.literal("work-graduated"),
  itemId: z.string(),
  domain: z.string(),
  via: z.enum(["card", "work", "graph"]),
});
export const HubKbChangedEventSchema = hubBase.extend({ type: z.literal("kb.changed"), entryIds: z.array(z.string()), domain: z.string().optional() });
/** The hub curator's sweep (KB curation in hubd): started once real work begins, one item per contribution, finished always follows a started (also on a throw: `error`). */
export const HubSweepStartedEventSchema = hubBase.extend({
  type: z.literal("sweep_started"),
  pending: z.number().int().nonnegative(),
  runId: z.string().optional(),
});
/**
 * The curator's decision for one contribution (the same summary the KB ledger `decision` event carries; optional: older hubs omit it).
 * Must stay in step with DecisionSummarySchema in packages/kb-core/src/schemas/events.ts (hubd's decision-drift test checks it).
 * `unchanged` (a merge the contribution agreed with) is reported as sweep_item outcome `merge`; `unclassified` has no sweep_item.
 * On a post-commit failure (receipt or move threw, then the item was parked) sweep_item.outcome is `parked` but `decision` carries the
 * committed outcome (create / merge / unchanged), matching the ledger.
 */
export const HubSweepDecisionSchema = z.object({
  /** `unchanged`: a merge the contribution agreed with; `unclassified`: no declared domain. */
  outcome: z.enum(["create", "merge", "unchanged", "reject", "parked", "unclassified"]),
  entryId: z.string().optional(),
  reason: z.string().optional(),
  routing: z
    .object({
      route: z.enum(["alias", "anchor", "similarity", "new"]),
      candidates: z.array(z.object({ id: z.string(), score: z.number() })),
      band: z.string().optional(),
      subject: z.object({ match: z.string(), valid: z.boolean(), reason: z.string().optional() }).optional(),
      confirm: z.object({ candidate: z.string(), score: z.number(), merge: z.boolean(), valid: z.boolean(), reason: z.string().optional() }).optional(),
      target: z.string().optional(),
      warning: z.string().optional(),
    })
    .optional(),
});
export type HubSweepDecision = z.infer<typeof HubSweepDecisionSchema>;
export const HubSweepItemEventSchema = hubBase.extend({
  type: z.literal("sweep_item"),
  /** Shared by sweep_started, its sweep_items and sweep_finished. Older hubs omit it. */
  runId: z.string().optional(),
  from: z.string(),
  denTopicId: z.string(),
  outcome: z.enum(["create", "merge", "reject", "parked"]),
  entryId: z.string().optional(),
  decision: HubSweepDecisionSchema.optional(),
  /** Where the resulting entry (create / merge) landed, when the hub could resolve it; absent otherwise. Older hubs omit all three. */
  domain: z.string().optional(),
  section: z.string().optional(),
  sectionTitle: z.string().optional(),
});
/**
 * The item the curator is working on changed: it started, or its route became known (the sweep's sweep-current.json was rewritten).
 * Emitted by hubd while a sweep runs, not by the sweep itself; the item's end is the sweep_item. Older hubs never send it.
 */
export const HubSweepProgressEventSchema = hubBase.extend({
  type: z.literal("sweep_progress"),
  from: z.string(),
  denTopicId: z.string(),
  /** Epoch ms the item started. */
  startedAt: z.number(),
  route: z.string().optional(),
});
export const HubSweepFinishedEventSchema = hubBase.extend({
  type: z.literal("sweep_finished"),
  runId: z.string().optional(),
  processed: z.number().int().nonnegative(),
  created: z.number().int().nonnegative(),
  merged: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  parked: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  error: z.string().optional(),
});
/**
 * `GET /v1/kb/activity` (hub): the hub curator's own ledger and receipts, no relay to a wolf.
 * Query: `since` = "7d" | "30d" | "all" | ISO timestamp (default "30d"), `before` = opaque cursor from `decisions.nextCursor`,
 * `limit` 1..200 (default 50, decisions page size), `domain` (restrict `changes` and growth to one domain).
 */
export const KbDecisionOutcomeSchema = HubSweepDecisionSchema.shape.outcome;
export type KbDecisionOutcome = z.infer<typeof KbDecisionOutcomeSchema>;
/** The latest ledger `decision` per (from, denTopicId, hash). `id`: the ledger event id. `superseded`: earlier decisions it replaced (e.g. parked, then merge). */
export const KbDecisionSchema = z.object({
  id: z.string(),
  at: z.string(),
  from: z.string(),
  denTopicId: z.string(),
  hash: z.string(),
  outcome: KbDecisionOutcomeSchema,
  entryId: z.string().optional(),
  reason: z.string().optional(),
  routing: HubSweepDecisionSchema.shape.routing,
  superseded: z.number().int().nonnegative().optional(),
  /** The entry's domain, else the contribution's hinted domain when it is a real domain. Absent when neither is known. */
  domain: z.string().optional(),
  /** Title of the resulting entry, when there is one. */
  title: z.string().optional(),
});
export type KbDecision = z.infer<typeof KbDecisionSchema>;
/** entry_written carries action create|merge|supersede; entry_retired maps to `retire`. Domain is resolved by the hub (entry_placed sectionId / entry file), not carried by the events. */
export const KbActivityChangeSchema = z.object({
  at: z.string(),
  entryId: z.string(),
  title: z.string().optional(),
  action: z.enum(["create", "merge", "supersede", "retire"]),
  from: z.string().optional(),
  denTopicId: z.string().optional(),
  /** The entry's domain (the group it is listed under). Absent when unplaced or on an older hub. */
  domain: z.string().optional(),
  /** Where it was filed: domain, then each section down to the one holding the entry. Absent when unresolvable or on an older hub. */
  path: z.array(z.object({ id: z.string(), title: z.string() })).optional(),
  /** The filing batch: a sweep run (same id as its sweep events), or one graduation / promote call. */
  runId: z.string().optional(),
});
export type KbActivityChange = z.infer<typeof KbActivityChangeSchema>;
export const KbActivityResponseSchema = z.object({
  generatedAt: z.string(),
  /** No absolute host paths. `hasDecisions`: the ledger holds any `decision` event (older ledgers have none). */
  source: z.object({
    lane: z.enum(["hub", "custom"]),
    hasDecisions: z.boolean(),
    curator: z.enum(["on", "off", "unknown"]),
    /** Capability: the hub answers non-blocking (readAsync), so a client may read every domain. Absent on an older hub. */ activityAsync: z
      .boolean()
      .optional(),
  }),
  incoming: z.object({
    total: z.number().int().nonnegative(),
    wolves: z.array(
      z.object({
        wolf: z.string(),
        pending: z.number().int().nonnegative(),
        oldestAgeMs: z.number().nonnegative().optional(),
        bad: z.number().int().nonnegative().optional(),
        /** At most 20 per wolf. */
        items: z.array(z.object({ denTopicId: z.string(), hash: z.string().optional(), ageMs: z.number().nonnegative(), domain: z.string().optional() })),
      }),
    ),
    /** Quarantined (`_bad/`) contributions with their reason, newest first, capped. */
    bad: z
      .array(
        z.object({
          id: z.string().optional(),
          wolf: z.string(),
          denTopicId: z.string().optional(),
          domainHint: z.string().optional(),
          reason: z.string(),
          at: z.string(),
        }),
      )
      .optional(),
  }),
  /** One summary per domain under the KB (every domain, even with no activity). `contributors`: wolves with decisions in range. */
  domains: z
    .array(
      z.object({
        domain: z.string(),
        entries: z.number().int().nonnegative(),
        waiting: z.number().int().nonnegative(),
        lastChangeAt: z.string().optional(),
        /** Wolves with create / merge / unchanged decisions in range (a rejected contribution does not make a contributor). */
        contributors: z.array(z.object({ wolf: z.string(), count: z.number().int().nonnegative() })),
        /** All decisions in range for the domain, and the newest few (so a block never depends on the overall page). */
        decided: z.number().int().nonnegative().optional(),
        recent: z.array(KbDecisionSchema).optional(),
      }),
    )
    .optional(),
  /** Per wolf, over the whole range: contributions that were rejected / parked / unclassified, with the latest few (see `incoming.bad` for quarantined). */
  attention: z
    .array(
      z.object({
        wolf: z.string(),
        reject: z.number().int().nonnegative(),
        parked: z.number().int().nonnegative(),
        unclassified: z.number().int().nonnegative(),
        bad: z.number().int().nonnegative(),
        items: z.array(KbDecisionSchema),
      }),
    )
    .optional(),
  decisions: z.object({
    items: z.array(KbDecisionSchema),
    nextCursor: z.string().optional(),
    total: z.number().int().nonnegative(),
    counts: z.object({
      create: z.number().int().nonnegative(),
      merge: z.number().int().nonnegative(),
      unchanged: z.number().int().nonnegative(),
      reject: z.number().int().nonnegative(),
      parked: z.number().int().nonnegative(),
      unclassified: z.number().int().nonnegative(),
    }),
  }),
  /** Latest 10 per domain, newest first. */
  changes: z.object({ domains: z.array(z.object({ domain: z.string(), items: z.array(KbActivityChangeSchema) })) }),
  sweep: z
    .object({
      running: z.boolean(),
      /** The contribution being worked on (from the sweep's sweep-current.json); absent when idle or on an older hub. */
      current: z.object({ from: z.string(), denTopicId: z.string(), startedAt: z.number(), route: z.string().optional() }).optional(),
      last: z.object({ finishedAt: z.string(), processed: z.number().int().nonnegative(), error: z.string().optional() }).optional(),
      /** ISO time the hub set when the outer budget aborted a sweep that has not ended yet; cleared when that sweep ends. Absent otherwise or on an older hub. */
      stuckSince: z.string().optional(),
    })
    .optional(),
});
export type KbActivityResponse = z.infer<typeof KbActivityResponseSchema>;
/** A daily usage summary was accepted by POST /v1/usage (v1 `usage.summary`). Counts only. */
export const HubUsageSummaryEventSchema = hubBase.extend({
  type: z.literal("usage.summary"),
  day: z.string(),
  machine: z.string(),
  wolf: z.string().optional(),
  rows: z.number().int().nonnegative(),
});
/**
 * The cursor cannot be replayed (too old, another hub boot, ahead of the hub) or the hub missed a ledger append: refetch.
 * Not a sequenced event: its `id` is the hub's CURRENT sequence (0 on a hub that has emitted nothing), so a client that stores
 * it as Last-Event-ID resumes with exactly the events after it.
 */
export const HubResyncEventSchema = hubBase.extend({ type: z.literal("resync"), id: z.number().int().nonnegative() });
export const HubEventSchema = z.discriminatedUnion("type", [
  HubWorkChangedEventSchema,
  HubWorkRequestChangedEventSchema,
  HubWorkGraduatedEventSchema,
  HubKbChangedEventSchema,
  HubSweepStartedEventSchema,
  HubSweepItemEventSchema,
  HubSweepProgressEventSchema,
  HubSweepFinishedEventSchema,
  HubUsageSummaryEventSchema,
  HubResyncEventSchema,
  V1_EVENT_SCHEMAS["graph.changed"],
  V1_EVENT_SCHEMAS["activity.recorded"],
]);
export type HubEvent = z.infer<typeof HubEventSchema>;
const HUB_EVENT_TYPES: ReadonlySet<string> = new Set(HubEventSchema.options.map((o) => o.shape.type.value));
export type ParsedHubEvent = { kind: "event"; event: HubEvent } | { kind: "unknown" } | { kind: "invalid"; error: z.ZodError };
/** Same ignore-unknown contract as parseWolfEvent. */
export function parseHubEvent(input: unknown): ParsedHubEvent {
  const env = z.object({ type: z.string() }).passthrough().safeParse(input);
  if (!env.success) return { kind: "invalid", error: env.error };
  if (!HUB_EVENT_TYPES.has(env.data.type)) return { kind: "unknown" };
  const ev = HubEventSchema.safeParse(input);
  return ev.success ? { kind: "event", event: ev.data } : { kind: "invalid", error: ev.error };
}
export type HubEventType = HubEvent["type"];
