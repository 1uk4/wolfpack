/**
 * F11 Activity history contract (12-activity.md, decisions 0050-0054). Nothing here persists anything: the hub store is F11 task 7-8.
 * An ActivityRecord is the row of `ledger/activity.jsonl`. It holds no content and no dollars.
 */
import { z } from "zod";
import { ACTIVITY_VERSION, ACTIVITY_BATCH_MAX, ActivityActorSchema, ActivityDetailSchema, ActivityTargetSchema, type ActivityVerb } from "./activity.js";

/**
 * Verbs that are persisted: state changes no ledger covers. Not persisted: `thread-active` / `thread-idle` / `owner-viewing` / `wolf-online`
 * / `wolf-offline` (flips and presence), `kb-read` / `kb-write` (the KB ledger covers writes; reads are never kept) and `work-touch` (work ledger).
 */
export const ACTIVITY_PERSISTED_VERBS = [
  "bound",
  "unbound",
  "subagent-spawned",
  "subagent-finished",
  "subagent-resumed",
  "contribution",
  "shipped",
  "needs-you",
  "answered",
  "work-handoff",
  "work-reviewed",
  "memory-observe",
  "memory-consolidate",
  "memory-promote",
  "curate-start",
  "curate-done",
  "runaway-killed",
] as const satisfies readonly ActivityVerb[];
export type ActivityPersistedVerb = (typeof ACTIVITY_PERSISTED_VERBS)[number];
export function isPersistedActivityVerb(verb: string): verb is ActivityPersistedVerb {
  return (ACTIVITY_PERSISTED_VERBS as readonly string[]).includes(verb);
}

/** `GET /v1/activity/history` query: every key optional, unknown keys rejected. `since`/`until` are epoch ms, inclusive; `limit` is clamped to the hub's max. */
export const ActivityHistoryQuerySchema = z
  .object({
    verb: z.string().min(1).max(64).optional(),
    actor: z.string().min(1).max(64).optional(),
    targetKind: z.string().min(1).max(32).optional(),
    targetId: z.string().min(1).max(200).optional(),
    workspace: z.string().min(1).max(64).optional(),
    since: z.coerce.number().int().nonnegative().optional(),
    until: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().min(1).optional(),
    cursor: z.string().min(1).max(400).optional(),
  })
  .strict();
export type ActivityHistoryQuery = z.infer<typeof ActivityHistoryQuerySchema>;

/** One merged history row (activity store, work ledger or KB ledger); content-free. */
export const ActivityHistoryRowSchema = z.object({
  source: z.enum(["activity", "work", "kb"]),
  id: z.string(),
  ts: z.number(),
  verb: z.string(),
  actor: ActivityActorSchema.optional(),
  target: ActivityTargetSchema.optional(),
  domain: z.string().optional(),
  workspace: z.string().optional(),
  data: ActivityDetailSchema.optional(),
});
/** `{items, next}` (decision 0106): `next` is the cursor for the following page, null on the last page; pass it back as `cursor`. */
export const ActivityHistoryPageSchema = z.object({ items: z.array(ActivityHistoryRowSchema), next: z.string().nullable() });
export type ActivityHistoryRowWire = z.infer<typeof ActivityHistoryRowSchema>;
export type ActivityHistoryPage = z.infer<typeof ActivityHistoryPageSchema>;

/**
 * Capability flag a hub advertises in the pack (`capabilities`) when it persists this verb set. A new persisted verb ships with the next
 * generation (`.v2`): a machine keeps the new verb back until the hub advertises it, and an older hub drops it per event (decision 0053).
 */
export const ACTIVITY_PERSIST_CAPABILITY = "activity.persist.v1" as const;
export const PackCapabilitiesSchema = z.array(z.string().min(1).max(64)).max(64);
export type PackCapabilities = z.infer<typeof PackCapabilitiesSchema>;

/** Stable pointer into the Record: the work item's full id plus the revision it was written at (decision 0052). Schema only. */
export const ActivityRecordRefSchema = z.object({ itemId: z.string().min(1), revision: z.string().min(1) }).strict();
export type ActivityRecordRef = z.infer<typeof ActivityRecordRefSchema>;

export const ActivityRecordSchema = z
  .object({
    v: z.literal(ACTIVITY_VERSION),
    /** Client-generated, stable across retries: the dedupe key. */
    id: z.string().min(1),
    ts: z.number().int().nonnegative(),
    verb: z.enum(ACTIVITY_PERSISTED_VERBS),
    actor: ActivityActorSchema,
    target: ActivityTargetSchema.optional(),
    /** Stamped by the hub at append from the target; only these rows of the merged reader carry it. */
    workspace: z.string().min(1).optional(),
    domain: z.string().min(1).optional(),
    ref: ActivityRecordRefSchema.optional(),
    data: ActivityDetailSchema.optional(),
  })
  .strict();
export type ActivityRecord = z.infer<typeof ActivityRecordSchema>;

/** Owner "answered" event (a card answered): schema only, no emitter until F13. */
export const ActivityAnsweredDataSchema = z.object({ threadId: z.string().min(1), cardId: z.string().min(1) }).strict();
export type ActivityAnsweredData = z.infer<typeof ActivityAnsweredDataSchema>;
export const ActivityAnsweredSchema = z.object({ verb: z.literal("answered"), data: ActivityAnsweredDataSchema }).strict();
export type ActivityAnswered = z.infer<typeof ActivityAnsweredSchema>;

/** Keep the valid records, count the rest. An unknown verb (a newer machine, an older hub) drops that record only. */
export function parseActivityRecordBatch(
  xs: unknown,
): { ok: true; records: ActivityRecord[]; dropped: number } | { ok: false; reason: "not-array" | "too-large" } {
  if (!Array.isArray(xs)) return { ok: false, reason: "not-array" };
  if (xs.length > ACTIVITY_BATCH_MAX) return { ok: false, reason: "too-large" };
  const records: ActivityRecord[] = [];
  for (const x of xs) {
    const r = ActivityRecordSchema.safeParse(x);
    if (r.success) records.push(r.data);
  }
  return { ok: true, records, dropped: xs.length - records.length };
}
