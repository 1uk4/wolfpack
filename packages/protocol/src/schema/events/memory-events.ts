import { z } from "zod";
import { IsoSchema } from "../iso.js";
import { ConsolidateResponseSchema } from "../memory/actions.js";

// ------------------------------------------------------- memory events

/**
 * What a memory event is about: a den topic, a session topic (consolidated, not yet promoted), or a work item
 * (+ feature) whose Record the observations feed. `topicId` is absent while it is not known yet (an observation
 * only lands in a pool).
 */
export const MemoryTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("den"), topicId: z.string().optional() }),
  z.object({ kind: z.literal("session"), topicId: z.string().optional() }),
  z.object({ kind: z.literal("work"), workId: z.string(), featureId: z.string().optional() }),
]);
export type MemoryTarget = z.infer<typeof MemoryTargetSchema>;

/**
 * Fields every MemoryEvent carries. Wolf-scoped, so it is NOT a ThreadEvent (no per-thread `id`); `threadId` is
 * present only when the event came out of a conversation. Payloads are metadata only: ids, counts and a one-line
 * summary, never the observation text itself.
 */
const memoryBase = z.object({
  wolf: z.string(),
  threadId: z.string().optional(),
  timestamp: IsoSchema,
  domain: z.string(),
  target: MemoryTargetSchema,
});

export const ObservationCapturedEventSchema = memoryBase.extend({
  type: z.literal("observation_captured"),
  count: z.number().int().nonnegative(),
  /** One line (first line of the first observation, capped at 120 chars). */
  summary: z.string(),
});
export const TopicConsolidatedEventSchema = memoryBase.extend({
  type: z.literal("topic_consolidated"),
  topicId: z.string(),
  /** Observations in the consolidation batch this topic came out of. */
  observationCount: z.number().int().nonnegative(),
  change: z.enum(["create", "merge"]),
});
export const ContributionEmittedEventSchema = memoryBase.extend({
  type: z.literal("contribution_emitted"),
  contributionId: z.string(),
  /** The KB inbox lane the contribution was written to, e.g. `inbox/<wolf>`. */
  lane: z.string(),
});
export const PromoteStartedEventSchema = memoryBase.extend({ type: z.literal("promote_started"), jobId: z.string() });
export const PromoteFinishedEventSchema = memoryBase.extend({
  type: z.literal("promote_finished"),
  jobId: z.string(),
  consolidated: z.number().int().nonnegative(),
  contributions: z.number().int().nonnegative(),
  /** Topics whose distill failed and stay pending for the next promote (absent = 0). */
  pending: z.number().int().positive().optional(),
});
export const PromoteFailedEventSchema = memoryBase.extend({
  type: z.literal("promote_failed"),
  jobId: z.string(),
  /** One line, capped. */
  message: z.string(),
});

/** A manual consolidate (the Consolidate button) began as a background job. */
export const ConsolidateStartedEventSchema = memoryBase.extend({ type: z.literal("consolidate_started"), jobId: z.string() });
/** A manual consolidate ended: `result` is the counts on success, or `error` (one line) when it failed. */
export const ConsolidateFinishedEventSchema = memoryBase.extend({
  type: z.literal("consolidate_finished"),
  jobId: z.string(),
  result: z.lazy(() => ConsolidateResponseSchema).optional(),
  error: z.string().optional(),
});

/** A bound consolidate folded observations into the work item's Record (target = the work item). */
export const RecordWrittenEventSchema = memoryBase.extend({
  type: z.literal("record_written"),
  /** Observations folded into the Record by this write. */
  observationCount: z.number().int().nonnegative(),
  /** Size of the Record body after the write, when known. */
  chars: z.number().int().nonnegative().optional(),
});
/** A den topic left the den: absorbed into a KB entry's lane or rejected (target = the den topic). */
export const TopicArchivedEventSchema = memoryBase.extend({
  type: z.literal("topic_archived"),
  topicId: z.string(),
  /** The KB entry id the topic was absorbed into; absent for rejects. */
  absorbedInto: z.string().optional(),
});
/** Librarian: a sweep began real work (never emitted for an idle tick). `domain` is "kb", `target` {kind:"den"}. */
export const SweepStartedEventSchema = memoryBase.extend({
  type: z.literal("sweep_started"),
  pending: z.number().int().nonnegative(),
  runId: z.string().optional(),
});
export const SweepOutcomeSchema = z.enum(["create", "merge", "reject", "parked"]);
export type SweepOutcome = z.infer<typeof SweepOutcomeSchema>;
/** Librarian: one contribution ended. `unclassified` receipts get no sweep_item (pipeline receipts only). */
export const SweepItemEventSchema = memoryBase.extend({
  type: z.literal("sweep_item"),
  /** The contributing wolf (the inbox lane). */
  from: z.string(),
  denTopicId: z.string(),
  outcome: SweepOutcomeSchema,
  runId: z.string().optional(),
  /** The resulting entry (create / merge). */
  entryId: z.string().optional(),
});
/** Librarian: a sweep that emitted sweep_started ended (always paired, also on failure). */
export const SweepFinishedEventSchema = memoryBase.extend({
  type: z.literal("sweep_finished"),
  runId: z.string().optional(),
  processed: z.number().int().nonnegative(),
  created: z.number().int().nonnegative(),
  merged: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  parked: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  /** One line, capped; set when the run threw. */
  error: z.string().optional(),
});

/** A memory run was skipped because the use is switched off for the provider key (Settings → Connections). Once per switch-off, not per tick. */
export const MemoryNoticeEventSchema = memoryBase.extend({
  type: z.literal("memory_notice"),
  reason: z.literal("use_off"),
  message: z.string(),
});

export const MemoryEventSchema = z.discriminatedUnion("type", [
  MemoryNoticeEventSchema,
  ObservationCapturedEventSchema,
  TopicConsolidatedEventSchema,
  ContributionEmittedEventSchema,
  PromoteStartedEventSchema,
  PromoteFinishedEventSchema,
  PromoteFailedEventSchema,
  ConsolidateStartedEventSchema,
  ConsolidateFinishedEventSchema,
  RecordWrittenEventSchema,
  TopicArchivedEventSchema,
  SweepStartedEventSchema,
  SweepItemEventSchema,
  SweepFinishedEventSchema,
]);
export type MemoryEvent = z.infer<typeof MemoryEventSchema>;
export type MemoryEventType = MemoryEvent["type"];

/** A MemoryEvent of a type this version does not know (envelope fields valid). Ignore it. */
export type ParsedMemoryEvent = { kind: "event"; event: MemoryEvent } | { kind: "unknown"; raw: unknown } | { kind: "invalid"; error: z.ZodError };

const MEMORY_TYPES: ReadonlySet<string> = new Set(MemoryEventSchema.options.map((o) => o.shape.type.value));
const MemoryEnvelopeSchema = z.object({ type: z.string() });

/** Same ignore-unknown contract as parseThreadEvent: unknown `type` -> `unknown`; known type, bad payload -> `invalid`. */
export function parseMemoryEvent(input: unknown): ParsedMemoryEvent {
  const env = MemoryEnvelopeSchema.safeParse(input);
  if (!env.success) return { kind: "invalid", error: env.error };
  if (!MEMORY_TYPES.has(env.data.type)) return { kind: "unknown", raw: input };
  const ev = MemoryEventSchema.safeParse(input);
  return ev.success ? { kind: "event", event: ev.data } : { kind: "invalid", error: ev.error };
}
