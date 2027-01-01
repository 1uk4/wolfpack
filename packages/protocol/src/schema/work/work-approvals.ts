/** Owner-approval requests for graduate, archive, reassign, wolf messages and tool calls (hubd). A worker token files a request; only a non-worker token decides it. */
import { z } from "zod";
import { GraduationContributionSchema } from "../index.js";
import { ConflictCardSchema } from "../../v1/conflict-card.js";
import { parseEtag } from "../../v1/revision.js";
import { WolfMessageSchema } from "./wolf-messages.js";
import { HiddenToolAskSchema, ToolAskSchema } from "../connections/tool-asks.js";
import { UserSchema } from "../connections/helper.js";

export const APPROVAL_KINDS = ["graduate", "archive", "reassign", "conflict", "message", "tool_call"] as const;
export const ApprovalKindSchema = z.enum(APPROVAL_KINDS);
export type ApprovalKind = z.infer<typeof ApprovalKindSchema>;
export const ApprovalStatusSchema = z.enum(["pending", "approved", "rejected"]);

/** The set a graduate approval sends: the distilled contributions the owner saw in the preview. */
export const ApprovalPreviewSchema = z
  .object({
    contributions: z.array(GraduationContributionSchema),
    /** 1-2 line summary of what the set puts in the KB (absent on older requests). */
    summary: z.string().optional(),
    /** Hub-set only (F9d, decision 0085): the tidied Record the preview held, applied at the owner's approval when the Record still hashes to `recordHash`. The hub drops it from a request a wolf files. */
    tidy: z.object({ recordHash: z.string(), record: z.string() }).optional(),
  })
  .passthrough();

/**
 * A `conflict` request: a machine's replayed write carried a stale If-Match. The hub applied nothing and holds both versions for the owner.
 * The payload wraps F1c's `ConflictCard` (queued write, the item as it is now, both revisions, resolutions reapply/discard) with the hub's
 * bookkeeping. Only the hub files it (a worker cannot POST kind "conflict"). approve = reapply the queued write on the current revision,
 * reject = discard it. There is no last-write-wins.
 */
export const ConflictPayloadSchema = z.object({
  card: ConflictCardSchema,
  /** The ETag the queued write carried (`If-Match`), verbatim. */
  queuedIfMatch: z.string(),
  /** The item's ETag when the card was filed, and its body then (the card's `current` holds the item fields). */
  currentEtag: z.string(),
  currentBody: z.string().nullable(),
  idempotencyKey: z.string(),
  /** Hub bookkeeping: the idempotency scope (JSON [kind, actor, key]) and request hash the final answer is stored under. */
  scope: z.string(),
  hash: z.string(),
});
export type ConflictPayload = z.infer<typeof ConflictPayloadSchema>;

/** The pre-F7-3 stored shape (etag strings, `theirs` and `mine`). Read only by `migrateConflictPayload`. */
export const LegacyConflictPayloadSchema = z.object({
  theirs: z.object({ etag: z.string(), revision: z.number().int(), item: z.record(z.string(), z.unknown()), body: z.string().nullable() }),
  mine: z.object({ method: z.string(), path: z.string(), body: z.unknown(), ifMatch: z.string() }),
  idempotencyKey: z.string(),
  scope: z.string(),
  hash: z.string(),
});

/**
 * A stored conflict payload in either shape, as the current one. A legacy payload had no machine or outbox type: the machine is the
 * requesting wolf (`ctx.wolf`), the type is `record` for a `/record` path and `work` otherwise. An `If-Match` that is not an ETag
 * (the 16-hex body-hash fallback) leaves the expected revision unknown: it is stored as one below the current revision (one above at 0).
 */
export function migrateConflictPayload(raw: unknown, ctx: { wolf: string; workId: string; raisedAt: string }): ConflictPayload {
  if (typeof raw === "object" && raw !== null && "card" in raw) return raw as ConflictPayload;
  const old = LegacyConflictPayloadSchema.parse(raw);
  const expected = parseEtag(old.mine.ifMatch)?.revision ?? (old.theirs.revision > 0 ? old.theirs.revision - 1 : 1);
  return {
    card: {
      kind: "conflict",
      outboxId: old.idempotencyKey,
      outboxType: /\/record\/?$/.test(old.mine.path) ? "record" : "work",
      itemId: ctx.workId,
      expectedRevision: expected,
      currentRevision: old.theirs.revision,
      queued: { method: old.mine.method as "PATCH", path: old.mine.path, body: old.mine.body },
      current: old.theirs.item,
      machine: ctx.wolf,
      raisedAt: ctx.raisedAt,
      resolutions: ["reapply", "discard"],
    },
    queuedIfMatch: old.mine.ifMatch,
    currentEtag: old.theirs.etag,
    currentBody: old.theirs.body,
    idempotencyKey: old.idempotencyKey,
    scope: old.scope,
    hash: old.hash,
  };
}

const requestShape = {
  id: z.string(),
  requestedBy: z.object({ wolf: z.string(), thread: z.string().optional() }),
  requestedAt: z.iso.datetime({ offset: true }),
  /** graduate: the stored distilled contribution set; null for archive and reassign. */
  preview: ApprovalPreviewSchema.nullable(),
  /** reassign: the new assignee; null otherwise. */
  target: z.string().nullable(),
  status: ApprovalStatusSchema,
  decidedAt: z.iso.datetime({ offset: true }).optional(),
  decidedBy: z.object({ device: z.string(), actor: z.string() }).optional(),
  /** Why the hub closed it itself (rejected, superseded: the item was graduated another way). Absent on an owner's decision. */
  reason: z.string().optional(),
  /** kind "conflict" only. */
  conflict: ConflictPayloadSchema.optional(),
  /** kind "conflict": set while an approve writes (crash guard); an approve on a card still marked is refused, the owner rejects it. */
  applying: z.boolean().optional(),
};
/** A request about a work item: every kind but `message` and `tool_call`. */
export const WorkApprovalRequestSchema = z.object({
  ...requestShape,
  workId: z.string(),
  kind: ApprovalKindSchema.exclude(["message", "tool_call"]),
});
export type WorkApprovalRequest = z.infer<typeof WorkApprovalRequestSchema>;
/** Kind "message": a wolf asks the owner to send a message to another wolf. It has no work item. */
export const MessageApprovalRequestSchema = z.object({
  ...requestShape,
  kind: z.literal("message"),
  workId: z.undefined().optional(),
  messageId: z.string(),
  from: z.string(),
  to: z.string(),
  /** The whole message text: the owner approves what they can read. */
  text: z.string(),
});
export type MessageApprovalRequest = z.infer<typeof MessageApprovalRequestSchema>;
/**
 * Kind "tool_call": a service call waiting for the owner. It has no work item, and a wolf files it through its tool-asks route.
 * `status` follows `ask.state`: pending; approved (also sending, done, not_sent, unknown); rejected (declined, expired, void).
 */
export const ToolCallApprovalRequestSchema = z.object({
  ...requestShape,
  kind: z.literal("tool_call"),
  workId: z.undefined().optional(),
  ask: z.union([ToolAskSchema, HiddenToolAskSchema]),
  /** The owner's name for the connection, sent to the owner only. `sameName`: another of the wolf's connections reads the same. */
  connection: z.object({ name: z.string(), sameName: z.boolean().optional() }).optional(),
  /** A helper's call only: the Linux user it came from. Any wolf of that user may have asked. */
  helperUser: UserSchema.optional(),
});
export type ToolCallApprovalRequest = z.infer<typeof ToolCallApprovalRequestSchema>;
/** `POST /v1/messages/:id/promote`. */
export const PromoteWolfMessageResponseSchema = z.object({ message: WolfMessageSchema, request: MessageApprovalRequestSchema });
export const ApprovalRequestSchema = z.union([WorkApprovalRequestSchema, MessageApprovalRequestSchema, ToolCallApprovalRequestSchema]);
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

/** `POST /v1/work/:id/requests`. `preview` is required for graduate; `target` for reassign. 409 `request_pending` (details.requestId) when one is already pending for the item. */
export const CreateApprovalRequestBodySchema = z.object({
  kind: ApprovalKindSchema.exclude(["message", "tool_call"]),
  wolf: z.string().min(1).optional(),
  thread: z.string().optional(),
  preview: ApprovalPreviewSchema.nullable().optional(),
  target: z.string().min(1).nullable().optional(),
});
export type CreateApprovalRequestBody = z.infer<typeof CreateApprovalRequestBodySchema>;

/**
 * `POST /v1/work/:id/graduate-direct` (owner/operator token only): the owner already approved (a card pick, the Graduate button), so the set
 * is sent and the item graduated and archived at once, with no pending request. Approval (who, device, when, how) goes to the Record.
 * 400 `invalid_request` when the item is already graduated/archived or the set is empty; 403 `request_forbidden` for a worker token.
 */
export const DirectGraduateBodySchema = z.object({
  contributions: z.array(GraduationContributionSchema).min(1),
  summary: z.string().optional(),
  /** Where the owner approved: "card" (batch card), "work" (the /work button), "graph" (the graph view). */
  via: z.enum(["card", "work", "graph"]),
  /** Lane the contributions are filed under; default the item's assignee, else the caller. */
  wolf: z.string().min(1).optional(),
});
export type DirectGraduateBody = z.infer<typeof DirectGraduateBodySchema>;
export const DirectGraduateResponseSchema = z.object({
  itemId: z.string(),
  domain: z.string(),
  /** 0 when this try only resumed the archive of an item whose set had already been sent. */
  sent: z.number().int(),
  archived: z.number().int(),
  via: z.enum(["card", "work", "graph"]),
  approvedBy: z.object({ actor: z.string(), device: z.string(), at: z.iso.datetime({ offset: true }) }),
});
export type DirectGraduateResponse = z.infer<typeof DirectGraduateResponseSchema>;

export const ApprovalResponseSchema = z.object({ request: ApprovalRequestSchema });
/** Batch decide (Needs you): one entry per id, each decided on its own; one failure never aborts the rest. */
export const DecideRequestsBodySchema = z.object({
  decisions: z
    .array(z.object({ id: z.string().min(1), action: z.enum(["approve", "reject"]), reason: z.string().optional() }))
    .min(1)
    .max(100),
});
export const DecideRequestsResponseSchema = z.object({
  results: z.array(
    z.union([
      z.object({ id: z.string(), ok: z.literal(true), request: ApprovalRequestSchema }),
      z.object({ id: z.string(), ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
    ]),
  ),
});
export const ApprovalListResponseSchema = z.object({ requests: z.array(ApprovalRequestSchema) });

/** The structured line an approval appends to the feature Record (written before the action, so an archive still finds the Record open). */
export const ApprovalAuditLineSchema = z.object({
  requestId: z.string(),
  kind: ApprovalKindSchema,
  actor: z.string(),
  device: z.string(),
  at: z.iso.datetime({ offset: true }),
  /** "sent: 3 contributions" | "stage archived" | "assignee <wolf>" */
  outcome: z.string(),
});
export type ApprovalAuditLine = z.infer<typeof ApprovalAuditLineSchema>;
