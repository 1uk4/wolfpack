import { z } from "zod";
import { IsoSchema } from "../iso.js";
import { CardClosedSchema, PendingCardSchema } from "../cards/card.js";
import { CardOutcomeSchema, EventIdSchema } from "./thread-events.js";
import { ThreadStatusSchema } from "../thread/basics.js";
import { AnyThreadSummarySchema } from "../thread/summary.js";

// ------------------------------------------------------- wolf events

/**
 * Wolf-scoped activity: what the sidebar and notifications need without opening every thread. `id` is minted per wolf
 * process (monotonic, positive) and is the SSE `id:` so a reconnect can resume with Last-Event-ID.
 */
const wolfBase = z.object({ id: EventIdSchema, wolf: z.string(), at: IsoSchema });
/** A thread's status changed (also sent once per thread as the baseline of a fresh connection). */
export const WolfThreadStatusEventSchema = wolfBase.extend({ type: z.literal("thread-status"), threadId: z.string(), status: ThreadStatusSchema });
/** A card was raised (or its held answer changed). Same payload as the thread event. */
export const WolfCardPendingEventSchema = wolfBase.extend({ type: z.literal("card-pending"), card: PendingCardSchema });
export const WolfCardSettledEventSchema = wolfBase.extend({
  type: z.literal("card-settled"),
  threadId: z.string(),
  callId: z.string(),
  outcome: CardOutcomeSchema,
  closed: CardClosedSchema.optional(),
});
/** The server cannot replay from the client's cursor: refetch threads and cards. */
export const WolfResyncEventSchema = wolfBase.extend({ type: z.literal("resync") });
/** A thread appeared or its summary changed (a subagent was spawned, or its state, step or tokens changed). Fold by `thread.id`. */
export const WolfThreadUpdatedEventSchema = wolfBase.extend({ type: z.literal("thread-updated"), thread: AnyThreadSummarySchema });

/** A thread's focus as `thread.focus-changed` carries it (same shape as presence focus; `itemId` is null for a workspace-only focus, `since` is ms epoch). */
export const ThreadFocusPayloadSchema = z.object({
  workspace: z.string().min(1).max(64),
  itemId: z.string().min(1).max(64).nullable().optional(),
  since: z.number().int().nonnegative(),
});
export const ThreadFocusChangedDataSchema = z.object({
  threadId: z.string().min(1),
  focus: ThreadFocusPayloadSchema.nullable(),
  previousItemId: z.string().min(1).max(64).nullable().optional(),
});
export type ThreadFocusChangedData = z.infer<typeof ThreadFocusChangedDataSchema>;
export const ThreadClosedDataSchema = z.object({
  threadId: z.string().min(1),
  reason: z.string().min(1).max(200),
  itemId: z.string().min(1).max(64).optional(),
});
export type ThreadClosedData = z.infer<typeof ThreadClosedDataSchema>;
/** The thread's focus moved or was cleared (ADR 0036). Additive, emitted beside `thread-updated`. */
export const WolfThreadFocusChangedEventSchema = wolfBase.extend({ type: z.literal("thread.focus-changed"), data: ThreadFocusChangedDataSchema });
/** The thread closed (its work graduated or was archived). Additive, emitted beside `thread-updated`. */
export const WolfThreadClosedEventSchema = wolfBase.extend({ type: z.literal("thread.closed"), data: ThreadClosedDataSchema });

export const ToolRunningDataSchema = z.object({
  threadId: z.string().min(1),
  toolName: z.string(),
  callId: z.string(),
  seconds: z.number().int().nonnegative(),
});
export type ToolRunningData = z.infer<typeof ToolRunningDataSchema>;
/** One tool call has been in flight for 5 min or more; repeated at most every 5 min per call. The console can show "running bash for 7 min". Additive: clients that don't know it ignore it (parseWolfEvent returns `unknown`). */
export const WolfThreadToolRunningEventSchema = wolfBase.extend({ type: z.literal("thread.tool-running"), data: ToolRunningDataSchema });

export const WolfEventSchema = z.discriminatedUnion("type", [
  WolfThreadToolRunningEventSchema,
  WolfThreadFocusChangedEventSchema,
  WolfThreadClosedEventSchema,
  WolfThreadStatusEventSchema,
  WolfCardPendingEventSchema,
  WolfCardSettledEventSchema,
  WolfResyncEventSchema,
  WolfThreadUpdatedEventSchema,
]);
export type WolfEvent = z.infer<typeof WolfEventSchema>;
export type WolfEventType = WolfEvent["type"];

const WOLF_EVENT_TYPES: ReadonlySet<string> = new Set(WolfEventSchema.options.map((o) => o.shape.type.value));

export type ParsedWolfEvent = { kind: "event"; event: WolfEvent } | { kind: "unknown" } | { kind: "invalid"; error: z.ZodError };

/** Same ignore-unknown contract as parseThreadEvent. */
export function parseWolfEvent(input: unknown): ParsedWolfEvent {
  const env = wolfBase.extend({ type: z.string() }).safeParse(input);
  if (!env.success) return { kind: "invalid", error: env.error };
  if (!WOLF_EVENT_TYPES.has(env.data.type)) return { kind: "unknown" };
  const ev = WolfEventSchema.safeParse(input);
  return ev.success ? { kind: "event", event: ev.data } : { kind: "invalid", error: ev.error };
}
