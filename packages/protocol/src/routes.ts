/** Wire headers, SSE constants and request/response bodies shared by the servers and clients. The route table is V1_ROUTES (v1/routes.ts). */
import { z } from "zod";
import { ContributionBodySchema } from "./schema/graduation/contribution.js";
import { ContributionCheckBodySchema, ContributionCheckResponseSchema, ContributionReceiptsResponseSchema } from "./schema/graduation/contribution-receipt.js";
import {
  PutThreadFocusBodySchema,
  ThreadPatchSchema,
  AnswerCardRequestSchema,
  SaveCardPageBodySchema,
  SubmitCardBodySchema,
  CardNoteBodySchema,
  BindCardTextBodySchema,
  CreateThreadBodyVariantsSchema,
  PendingCardSchema,
  SubmitRequestSchema,
  SubagentSummarySchema,
  AnyThreadSummarySchema,
  WolfSummarySchema,
} from "./schema/index.js";

export { ATTACHMENT_NAME_HEADER } from "./schema/thread/attachments.js";
/** Request header carrying the client's protocol version (single integer). */
export const PROTOCOL_VERSION_HEADER = "X-Protocol-Version";
/** SSE resume: standard header, or the `?from=` query fallback. */
export const LAST_EVENT_ID_HEADER = "Last-Event-ID";
/** Terminator frame payload (`data: [DONE]`) sent when a stream ends at turn-end. */
export const SSE_DONE = "[DONE]";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Wire bodies: the path carries the identifier, so it is dropped from the body. */
export const SubmitBodySchema = SubmitRequestSchema.omit({ threadId: true });
export type SubmitBody = z.infer<typeof SubmitBodySchema>;
export const CreateThreadBodySchema = CreateThreadBodyVariantsSchema;
export type CreateThreadBody = z.infer<typeof CreateThreadBodySchema>;

export const AnswerCardBodySchema = AnswerCardRequestSchema.omit({ threadId: true, callId: true });
export type AnswerCardBody = z.infer<typeof AnswerCardBodySchema>;
export { SaveCardPageBodySchema, SubmitCardBodySchema, CardNoteBodySchema, BindCardTextBodySchema } from "./schema/index.js";
export { PutThreadFocusBodySchema, ThreadPatchSchema } from "./schema/index.js";
export const ListCardsResponseSchema = z.object({ cards: z.array(PendingCardSchema) });

/**
 * Hub contribution submission body: the contribution's fields (the kb `ContributionSchema`: from, denTopicId, change, contentHash,
 * prevHash, domainHint, summary, submitted, body, + optional provenance) as JSON. The protocol only requires an object; hubd validates
 * it against the kb schema and quarantines a non-conforming one.
 */
/** Optional body of hubHoldWork / hubUnholdWork: the wolf a worker token acts for (see the route docs). */
export const HoldWorkBodySchema = z.object({ wolf: z.string().optional() });
export const SubmitContributionBodySchema = ContributionBodySchema;
export const SubmitContributionResponseSchema = z.object({
  /** The stored file name, `<denTopicId>-<10 hex of contentHash>.md`. */
  id: z.string(),
  /** The submitting wolf's lane (`contributions/<wolf>/`). */
  wolf: z.string(),
  /** true: the same contribution (topic + content hash) was already stored; nothing was written. */
  duplicate: z.boolean(),
});

// The receipts and check schemas live in contribution-receipt.ts (F9b-4); the names stay exported from here.
export { ContributionReceiptsResponseSchema, ContributionCheckBodySchema, ContributionCheckResponseSchema };
export const KbMatchBodySchema = z.object({
  candidates: z
    .array(z.object({ title: z.string(), body: z.string(), domain: z.string().optional() }))
    .min(1)
    .max(50),
});
const KbMatchSchema = z.object({ domain: z.string(), id: z.string(), title: z.string(), score: z.number(), bodySimilarity: z.number() });
export const KbMatchResponseSchema = z.object({
  method: z.enum(["embeddings", "text"]),
  fallback: z.string().optional(),
  results: z.array(z.object({ title: z.string(), label: z.enum(["new", "update", "duplicate"]), matches: z.array(KbMatchSchema) })),
});

export const ListWolvesResponseSchema = z.object({
  wolves: z.array(WolfSummarySchema),
  items: z.array(z.unknown()).optional(),
  next: z.string().nullable().optional(),
});
export const ListThreadsResponseSchema = z.object({
  /** wolfd and the stub answer the v1 page `{items, next}` (work-wolfpack-dbGLqeS); `threads` is the older answer. */
  threads: z.array(AnyThreadSummarySchema).optional(),
  items: z.array(AnyThreadSummarySchema).optional(),
  next: z.string().nullable().optional(),
  /** Additive (hub cross-wolf list only): wolves whose threads are missing: host offline/asleep (from presence), or online but did not answer (`error`). */
  unavailable: z.array(z.object({ wolf: z.string(), presence: z.enum(["online", "asleep", "offline"]), error: z.string().optional() })).optional(),
});
export const ListChildrenResponseSchema = z.object({
  threads: z.array(SubagentSummarySchema).optional(),
  items: z.array(SubagentSummarySchema).optional(),
  next: z.string().nullable().optional(),
});
export const AbortResponseSchema = z.object({ ok: z.literal(true) });

/** Which wolf a wolf-scoped /v1 request belongs to (hub and workerd both use this on params the route matcher already decoded): the name in `wolves/:name/*`, or the prefix of the thread id `<wolf>/<rest>`. */
export function wolfForRoute(params: Record<string, string>, query?: URLSearchParams): string | undefined {
  if (params.name !== undefined) return params.name;
  const q = query?.get("wolf");
  if (q) return q;
  if (params.id !== undefined) {
    const i = params.id.indexOf("/");
    return i > 0 ? params.id.slice(0, i) : undefined;
  }
  return undefined;
}
