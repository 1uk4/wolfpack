/**
 * Batch PATCH `/v1/work` (design 06 §1 "Batch PATCH"): at most 50 ops, all or nothing, each op names its item and carries its own
 * `if_match`. Shapes and the precondition check only; the hub applies the batch in F7.
 *
 * Failure rule: if any op's `if_match` differs from the item's current revision, the whole batch fails with 412
 * `precondition_failed` and nothing is applied. `details` names the first failing op (`index`, `id`) and the current `etag`.
 * An op naming an item that does not exist fails the batch with 404 `not_found` (same `details`, no `etag`).
 */
import { z } from "zod";
import { PATCH_BATCH_MAX, PatchWorkOpSchema } from "../work-writes.js";
import { V1ErrorEnvelopeSchema, v1ErrorStatus } from "./errors.js";

export const BATCH_MAX_OPS = PATCH_BATCH_MAX;

/** One op: the single-item patch fields (strict, exactly as `PatchWorkOpSchema`) plus the target `id` and its `if_match` revision. */
export const BatchPatchOpSchema = PatchWorkOpSchema.extend({
  id: z.string().min(1),
  if_match: z.string().min(1),
});
export type BatchPatchOp = z.infer<typeof BatchPatchOpSchema>;

export const BatchPatchRequestSchema = z.object({ ops: z.array(BatchPatchOpSchema).min(1).max(BATCH_MAX_OPS) }).strict();
export type BatchPatchRequest = z.infer<typeof BatchPatchRequestSchema>;

/** Success: one result per op, in request order, with the item's new revision. */
export const BatchPatchResponseSchema = z
  .object({ results: z.array(z.object({ id: z.string(), etag: z.string() }).strict()) })
  .strict();
export type BatchPatchResponse = z.infer<typeof BatchPatchResponseSchema>;

/** Failure body: the standard v1 envelope. */
export const BatchPatchErrorSchema = V1ErrorEnvelopeSchema;

export type BatchPreconditionResult =
  | { ok: true }
  | {
      ok: false;
      status: 412 | 404;
      code: "precondition_failed" | "not_found";
      message: string;
      details: { index: number; id: string; etag?: string };
    };

/**
 * Check every op's `if_match` against `current` (item id to its current revision, absent = no such item).
 * Returns the first failing op in request order. Call it inside the write lock, before applying anything.
 */
export function checkBatchPreconditions(ops: readonly Pick<BatchPatchOp, "id" | "if_match">[], current: Readonly<Record<string, string | undefined>>): BatchPreconditionResult {
  for (let index = 0; index < ops.length; index++) {
    const { id, if_match } = ops[index]!;
    const etag = current[id];
    if (etag === undefined) {
      return { ok: false, status: v1ErrorStatus("not_found") as 404, code: "not_found", message: `work item ${id} does not exist (op ${index})`, details: { index, id } };
    }
    if (etag !== if_match) {
      return { ok: false, status: v1ErrorStatus("precondition_failed") as 412, code: "precondition_failed", message: `work item ${id} changed since it was read (op ${index}); no op was applied`, details: { index, id, etag } };
    }
  }
  return { ok: true };
}
