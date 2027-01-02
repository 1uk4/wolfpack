import { z } from "zod";
import { IsoSchema } from "../iso.js";
import { ActorSchema } from "../actor/actor.js";
import { CardAnswersSchema, CardClosedSchema, PendingCardSchema } from "../cards/card.js";
import { ThreadDetailSchema, ThreadMessageSchema } from "../thread/detail.js";

export const EventIdSchema = z.number().int().positive();

/** Envelope fields every event carries, whatever its type. */
export const EventEnvelopeSchema = z.object({
  id: EventIdSchema,
  threadId: z.string(),
  at: IsoSchema,
  /** The actor that caused the event. */
  actor: ActorSchema,
  type: z.string(),
});
export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;

const base = EventEnvelopeSchema.omit({ type: true });
const turnId = z.string();

/** A turn in flight, as of the snapshot. */
export const InFlightPartialSchema = z.object({
  turnId: z.string(),
  text: z.string(),
  thinking: z.string().optional(),
});
export type InFlightPartial = z.infer<typeof InFlightPartialSchema>;

export const TurnStartEventSchema = base.extend({
  type: z.literal("turn-start"),
  turnId,
  /** Additive: the server clock when the turn began (same value as `ThreadSummary.turnStartedAt`). Absent on older servers. */
  startedAt: IsoSchema.optional(),
});
export const TextDeltaEventSchema = base.extend({ type: z.literal("text-delta"), turnId, text: z.string() });
export const ThinkingDeltaEventSchema = base.extend({ type: z.literal("thinking-delta"), turnId, text: z.string() });
export const ToolStartEventSchema = base.extend({
  type: z.literal("tool-start"),
  turnId,
  callId: z.string(),
  name: z.string(),
  args: z.unknown(),
});
/** The model is writing a tool call (its arguments are still streaming); `tool-start` follows when it runs. Additive: older clients ignore it. */
export const ToolWritingEventSchema = base.extend({
  type: z.literal("tool-writing"),
  turnId,
  callId: z.string().optional(),
  contentIndex: z.number().int().nonnegative(),
  name: z.string(),
});
/** `output` of a running call may be only its tail; the whole text comes with tool-end. */
export const ToolUpdateEventSchema = base.extend({
  type: z.literal("tool-update"),
  turnId,
  callId: z.string(),
  output: z.string(),
});
export const ToolEndEventSchema = base.extend({
  type: z.literal("tool-end"),
  turnId,
  callId: z.string(),
  result: z.string(),
  isError: z.boolean(),
});
export const TurnEndReasonSchema = z.enum(["complete", "aborted", "error"]);
export const TurnEndEventSchema = base.extend({
  type: z.literal("turn-end"),
  turnId,
  reason: TurnEndReasonSchema,
});
export const ErrorEventSchema = base.extend({
  type: z.literal("error"),
  turnId: turnId.optional(),
  message: z.string(),
});
/** A structured object was shown or revised. Fold by `objectId`: the highest `rev` wins, shown at its first position. */
export const ObjectUpsertEventSchema = base.extend({
  type: z.literal("object-upsert"),
  turnId,
  objectId: z.string().min(1),
  objectType: z.string(),
  rev: z.number().int().positive(),
  data: z.unknown(),
  /** Length of the turn's merged assistant text when the object appeared; same anchor as `ThreadObject.textOffset`. Absent for a mid-turn joiner. */
  textOffset: z.number().int().nonnegative().optional(),
  /** Additive: explicit pin state and its token, as on `ThreadObject` (absent when the call did not set `pinned`). */
  pinned: z.boolean().optional(),
  pinRev: z.number().int().positive().optional(),
});
/** The agent pinned or unpinned an object (the `pin` tool). Fold onto the object: `pinned`/`pinRev` replace the earlier ones when `pinRev` is higher. */
export const ObjectPinEventSchema = base.extend({
  type: z.literal("object-pin"),
  turnId,
  objectId: z.string().min(1),
  pinned: z.boolean(),
  pinRev: z.number().int().positive(),
});
/**
 * Baseline thread state. A consumer that receives one discards everything it
 * holds for the thread and rebuilds from `thread` (+ `inFlight`); events with
 * id <= upToId are superseded. Servers may send one at any time (stale resume).
 */
export const SnapshotEventSchema = base.extend({
  type: z.literal("snapshot"),
  upToId: z.number().int().nonnegative(),
  thread: ThreadDetailSchema,
  inFlight: InFlightPartialSchema.optional(),
});

/**
 * A card is waiting for the operator: raised, or its held answer changed (fold by `callId`, the latest wins). Additive:
 * older clients skip it and read `ThreadDetail.pendingCards` instead.
 */
export const CardPendingEventSchema = base.extend({ type: z.literal("card-pending"), card: PendingCardSchema });
/** How a pending card left the pending list: answered (the answer was submitted) or dismissed (a plain submit superseded it). */
export const CardOutcomeSchema = z.enum(["answered", "dismissed"]);
export type CardOutcome = z.infer<typeof CardOutcomeSchema>;
/** `closed` is additive and finer than `outcome` (a skip and a supersede are both `dismissed`, so older clients keep working). */
export const CardSettledEventSchema = base.extend({
  type: z.literal("card-settled"),
  callId: z.string(),
  outcome: CardOutcomeSchema,
  closed: CardClosedSchema.optional(),
  withdrawn: z.boolean().optional(),
  /** A superseded paged card: the pages already answered, how many pages were moved past, and text typed but not submitted (the console shows them as answered). */
  pageAnswers: CardAnswersSchema.optional(),
  pagesDone: z.number().int().nonnegative().optional(),
  draft: CardAnswersSchema.optional(),
});

/** A message entry was stored (the owner's text, a steer, a report or sub-agent message): fold by `message.id`. Assistant text still streams as deltas. */
export const MessageEventSchema = base.extend({ type: z.literal("message"), message: ThreadMessageSchema });
/**
 * The context is compacting or has stopped (automatic or manual). Additive: older clients skip it and read
 * `GET .../context` (`compacting`) instead. Sent once per transition.
 */
export const ContextChangedEventSchema = base.extend({ type: z.literal("context-changed"), compacting: z.boolean() });
export const ThreadEventSchema = z.discriminatedUnion("type", [
  TurnStartEventSchema,
  TextDeltaEventSchema,
  ThinkingDeltaEventSchema,
  ToolWritingEventSchema,
  ToolStartEventSchema,
  ToolUpdateEventSchema,
  ToolEndEventSchema,
  TurnEndEventSchema,
  ErrorEventSchema,
  ObjectUpsertEventSchema,
  ObjectPinEventSchema,
  CardPendingEventSchema,
  CardSettledEventSchema,
  MessageEventSchema,
  ContextChangedEventSchema,
  SnapshotEventSchema,
]);
export type ThreadEvent = z.infer<typeof ThreadEventSchema>;
export type ThreadEventType = ThreadEvent["type"];

/** An envelope-valid event of a type this version does not know. Ignore it. */
export interface UnknownThreadEvent {
  envelope: EventEnvelope;
  raw: unknown;
}

export type ParsedThreadEvent = { kind: "event"; event: ThreadEvent } | { kind: "unknown"; event: UnknownThreadEvent } | { kind: "invalid"; error: z.ZodError };

const KNOWN_TYPES: ReadonlySet<string> = new Set(ThreadEventSchema.options.map((o) => o.shape.type.value));

/**
 * The ignore-unknown contract. Known type -> fully validated event. Unknown
 * type with a valid envelope -> `unknown` (consumers skip it, never throw).
 * Malformed envelope, or a known type with a bad payload -> `invalid`.
 */
export function parseThreadEvent(input: unknown): ParsedThreadEvent {
  const env = EventEnvelopeSchema.safeParse(input);
  if (!env.success) return { kind: "invalid", error: env.error };
  if (!KNOWN_TYPES.has(env.data.type)) return { kind: "unknown", event: { envelope: env.data, raw: input } };
  const ev = ThreadEventSchema.safeParse(input);
  return ev.success ? { kind: "event", event: ev.data } : { kind: "invalid", error: ev.error };
}
