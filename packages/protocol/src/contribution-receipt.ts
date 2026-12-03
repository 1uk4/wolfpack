/**
 * Contribution receipts and the hash check, typed (F9b-4; decision 0082).
 *
 * One receipt per contribution (a contribution is a den topic id plus a content hash). A topic sent to two workspaces is two
 * contributions with two receipts, each naming its own workspace, so nothing is ambiguous.
 *
 *  - `GET /v1/contributions/receipts?wolf=&limit=&cursor=` answers `{curated, receipts, next?}`. `curated` is the old answer
 *    (every den topic id the curator handled), kept for readers that predate receipts; `receipts` is one page of typed
 *    receipts, in receipt-id order, and `next` is the cursor for the following page.
 *  - `POST /v1/contributions/check` takes at most `CONTRIBUTION_CHECK_MAX_ITEMS` items per call: a longer list is sent in pages.
 */
import { z } from "zod";

/** What the KB decided for one contribution. */
export const ContributionDecisionSchema = z.enum(["create", "merge", "reject", "parked"]);
export type ContributionDecision = z.infer<typeof ContributionDecisionSchema>;

export const ContributionReceiptSchema = z
  .object({
    /** `<denTopicId>-<10 hex of contentHash>`: the contribution this receipt answers, and the paging cursor. */
    id: z.string(),
    denTopicId: z.string(),
    /** First 10 hex characters of the contribution's content hash (the receipt file name carries no more). */
    hashTag: z.string(),
    /** The workspace (KB domain) the contribution went to. Absent only for a receipt written before F9b-4 whose contribution file is gone. */
    workspace: z.string().optional(),
    decision: ContributionDecisionSchema,
    /** create and merge: the entry written (primary first); reject: the routing target when known. */
    targetId: z.string().optional(),
    /** Every entry the contribution produced, primary first. */
    targets: z.array(z.string()).optional(),
    /** reject and parked: why. */
    reason: z.string().optional(),
    /** When the curator handled it ("YYYY-MM-DD HH:MM"). */
    processed: z.string().optional(),
  })
  .strict();
export type ContributionReceipt = z.infer<typeof ContributionReceiptSchema>;

export const CONTRIBUTION_RECEIPTS_DEFAULT_LIMIT = 200;
export const CONTRIBUTION_RECEIPTS_MAX_LIMIT = 500;
export const CONTRIBUTION_CHECK_MAX_ITEMS = 2000;

/** Query of the receipts route: `wolf` as before, plus the page. */
export const ContributionReceiptsQuerySchema = z.object({
  wolf: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(CONTRIBUTION_RECEIPTS_MAX_LIMIT).optional(),
  cursor: z.string().max(300).optional(),
});
export type ContributionReceiptsQuery = z.infer<typeof ContributionReceiptsQuerySchema>;

export const ContributionReceiptPageSchema = z.object({
  receipts: z.array(ContributionReceiptSchema),
  /** Pass as `cursor` for the next page; absent on the last page. */
  next: z.string().optional(),
});
export type ContributionReceiptPage = z.infer<typeof ContributionReceiptPageSchema>;

/** The answer: the typed page, plus the old `curated` list (unpaged, for old readers) on the first page only: a later page does not rescan the directory. */
export const ContributionReceiptsResponseSchema = ContributionReceiptPageSchema.extend({ curated: z.array(z.string()).optional() });
export type ContributionReceiptsResponse = z.infer<typeof ContributionReceiptsResponseSchema>;

export const ContributionCheckItemSchema = z.object({ denTopicId: z.string().min(1).max(200), contentHash: z.string().max(200).optional() });
export const ContributionCheckBodySchema = z.object({ items: z.array(ContributionCheckItemSchema).max(CONTRIBUTION_CHECK_MAX_ITEMS) });
export const ContributionCheckResponseSchema = z.object({ unchanged: z.array(z.string()) });
export type ContributionCheckBody = z.infer<typeof ContributionCheckBodySchema>;
export type ContributionCheckResponse = z.infer<typeof ContributionCheckResponseSchema>;
