import { z } from "zod";
import { IsoSchema } from "../iso.js";
import { PendingCardSchema } from "../cards/card.js";
import { ThreadObjectSchema } from "../objects/objects.js";
import { AnyThreadSummarySchema, ThreadToolCallSchema } from "./summary.js";

export const AttachmentRefSchema = z.object({ id: z.string() });
export type AttachmentRef = z.infer<typeof AttachmentRefSchema>;

/** An uploaded attachment, as stored by the wolf. Type-agnostic: `mimeType` says what it is. */
export const AttachmentSchema = z.object({
  /** Opaque id; pass it back as an `AttachmentRef`. */
  id: z.string(),
  /** Original file name when the client sent one, else a generated `<id>.<ext>`. */
  name: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

/**
 * A compaction marker (additive, optional): the thread was compacted at this point. Such a message has role
 * "assistant" and empty `text` (an older client shows an empty assistant row); clients render a divider instead.
 * `summary` is the summary text without pi-durable's wrapper; `reason` is why it ran ("manual", "threshold", ...).
 */
export const ThreadCompactionSchema = z.object({
  summary: z.string(),
  reason: z.string().optional(),
});
export type ThreadCompaction = z.infer<typeof ThreadCompactionSchema>;

export const ThreadMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  /** ISO timestamp. */
  at: IsoSchema,
  /** Assistant messages only: the tool calls of the (merged) rounds, in call order. Optional: old servers omit it. */
  tools: z.array(ThreadToolCallSchema).optional(),
  /** Assistant messages only: structured objects first shown in this message, latest rev per objectId. Optional: old servers omit it. */
  objects: z.array(ThreadObjectSchema).optional(),
  /**
   * User messages only (additive, optional: old servers omit it): the attachments the message was sent with, in send
   * order. `text` is unchanged model-facing text and still ends with the `[Attached image: <path>]` lines; clients
   * show the attachments (fetch bytes with `getAttachment`) and may strip those lines from the displayed text.
   */
  attachments: z.array(AttachmentSchema).optional(),
  /** Additive, optional: this entry marks a compaction (see ThreadCompactionSchema); older servers never send it. */
  compaction: ThreadCompactionSchema.optional(),
});
export type ThreadMessage = z.infer<typeof ThreadMessageSchema>;

/** A thread detail carries every summary field, subagent ones included (a subagent thread is read through the same route; `parentThreadId` is absent on home and feature threads). */
export const ThreadDetailSchema = AnyThreadSummarySchema.extend({
  messages: z.array(ThreadMessageSchema),
  /** True while a turn is streaming. */
  busy: z.boolean(),
  /** Id of the latest event emitted on this thread (0 if none). */
  lastEventId: z.number().int().nonnegative(),
  /** Additive: cards waiting for the operator (survives reconnect and restart). Absent = none / older server. */
  pendingCards: z.array(PendingCardSchema).optional(),
  /**
   * Paging (additive; absent = the whole transcript is in `messages`, i.e. an older server or an unpaged request).
   * `GET /v1/threads/:id?limit=N` returns the newest page; `?limit=N&before=<cursor>` the N messages before it.
   * `hasMore`: older messages exist before the first returned one. `cursor`: id of the first returned message.
   */
  hasMore: z.boolean().optional(),
  cursor: z.string().optional(),
});
export type ThreadDetail = z.infer<typeof ThreadDetailSchema>;
