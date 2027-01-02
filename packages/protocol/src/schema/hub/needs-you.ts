import { z } from "zod";
import { CardAnswersSchema, CardSchema } from "../index.js";
import { pageSchema } from "../../v1/pagination.js";

/**
 * GET /v1/needs-you (decision 0072): what waits for the owner, answered by the hub on read. Pending cards of every wolf, pending owner
 * approvals and conflict cards. `counts` covers everything the caller may see; `items` is one page, oldest first, `key` as the tie-break.
 */
export const NeedsYouKindSchema = z.enum(["card", "approval", "conflict", "loop"]);
export type NeedsYouKind = z.infer<typeof NeedsYouKindSchema>;

export const NeedsYouItemSchema = z.strictObject({
  /** `card:<wolf>:<threadId>:<callId>`, `approval:<rid>`, `conflict:<id>` or `loop:<workId>`. Stable across refetches. */
  key: z.string().min(1),
  kind: NeedsYouKindSchema,
  /** ms since epoch is avoided on purpose: an ISO time, the same as every other raisedAt. */
  raisedAt: z.string(),
  /** What the row says: the card title, else the first field label, else "Question"; for a request "<kind> approval: <work id>". */
  headline: z.string(),
  // card
  wolf: z.string().optional(),
  threadId: z.string().optional(),
  threadTitle: z.string().optional(),
  /** The thread a sub-agent's card is answered from (the parent chain's root); absent when the card's own thread is the host. */
  hostThreadId: z.string().optional(),
  hostTitle: z.string().optional(),
  callId: z.string().optional(),
  card: CardSchema.optional(),
  heldAnswer: CardAnswersSchema.optional(),
  // approval and conflict
  requestId: z.string().optional(),
  workId: z.string().optional(),
  approvalKind: z.string().optional(),
  title: z.string().optional(),
  outboxId: z.string().optional(),
  resolutions: z.array(z.string()).optional(),
});
export type NeedsYouItem = z.infer<typeof NeedsYouItemSchema>;

export const NeedsYouQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().min(1).max(512).optional(),
  /** `message`: also wolf message requests; `tool_call`: those and waiting tool calls. A client that does not ask could not parse or show them. */
  include: z.enum(["message", "tool_call"]).optional(),
  held: z.literal("1").optional(),
});
export type NeedsYouQuery = z.infer<typeof NeedsYouQuerySchema>;

/** The repo's page shape `{items, next}` (`next`: cursor of the following page, null on the last) plus `counts` and `stale`. */
export const NeedsYouSchema = pageSchema(NeedsYouItemSchema).extend({
  counts: z.strictObject({
    total: z.number().int().nonnegative(),
    card: z.number().int().nonnegative(),
    approval: z.number().int().nonnegative(),
    conflict: z.number().int().nonnegative(),
    loop: z.number().int().nonnegative(),
  }),
  /** Wolves the hub could not read just now (offline, asleep, slow, bad answer). Their cards come from the last good answer: up to 60 s old, or of any age with `held=1`. */
  stale: z.array(z.string()),
});
export type NeedsYou = z.infer<typeof NeedsYouSchema>;
