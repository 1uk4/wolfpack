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
import { ifMatchHolds, parseEtag, parseIfMatch, type PreconditionFailedDetails } from "./revision.js";

export const BATCH_MAX_OPS = PATCH_BATCH_MAX;

/** `recordAppend` is one field made of `op`, `lines` and `group`; every other key counts once. */
function patchFieldCount(op: Record<string, unknown>): number {
  const keys = Object.keys(op).filter((k) => k !== "id" && k !== "if_match" && op[k] !== undefined);
  const append = keys.filter((k) => k === "op" || k === "lines" || k === "group").length;
  return keys.length - append + (append > 0 ? 1 : 0);
}

/**
 * One op: the single-item patch fields (strict, the same keys as `PatchWorkOpSchema`) plus the target `id` and its `if_match`
 * revision. Unlike `PatchWorkOpSchema`, which documents but does not enforce it, exactly one field per op is enforced here.
 */
export const BatchPatchOpSchema = PatchWorkOpSchema.extend({
  id: z.string().min(1),
  /** An ETag such as `3fa9c01b.3`, or `*`: the same grammar as the `If-Match` header (`parseIfMatch`). */
  if_match: z.string().refine((v) => parseIfMatch(v) !== undefined, 'must be an ETag such as 3fa9c01b.3, or *'),
}).refine((op) => patchFieldCount(op) === 1, { message: "an op must carry exactly one field to change" });
export type BatchPatchOp = z.infer<typeof BatchPatchOpSchema>;

/** Ops name distinct items: two ops on one `id` are rejected (their `if_match` revisions could not both hold). */
export const BatchPatchRequestSchema = z
  .object({ ops: z.array(BatchPatchOpSchema).min(1).max(BATCH_MAX_OPS) })
  .strict()
  .superRefine((req, ctx) => {
    const seen = new Set<string>();
    req.ops.forEach((op, i) => {
      if (seen.has(op.id)) ctx.addIssue({ code: "custom", path: ["ops", i, "id"], message: `duplicate op for item ${op.id}` });
      seen.add(op.id);
    });
  });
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
      details: Required<Pick<PreconditionFailedDetails, "index" | "id">> & Pick<PreconditionFailedDetails, "etag">;
    };

/**
 * Check every op's `if_match` against `current` (item id to its current ETag `<epoch>.<revision>`, absent = no such item).
 * `*` matches any existing item, as for the `If-Match` header.
 * Returns the first failing op in request order. Call it inside the write lock, before applying anything.
 */
export function checkBatchPreconditions(ops: readonly Pick<BatchPatchOp, "id" | "if_match">[], current: Readonly<Record<string, string | undefined>>): BatchPreconditionResult {
  for (let index = 0; index < ops.length; index++) {
    const { id, if_match } = ops[index]!;
    const etag = current[id];
    if (etag === undefined) {
      return { ok: false, status: v1ErrorStatus("not_found") as 404, code: "not_found", message: `work item ${id} does not exist (op ${index})`, details: { index, id } };
    }
    const wanted = parseIfMatch(if_match);
    const revision = parseEtag(etag);
    if (wanted === undefined || revision === undefined || !ifMatchHolds(wanted, revision)) {
      return { ok: false, status: v1ErrorStatus("precondition_failed") as 412, code: "precondition_failed", message: `work item ${id} changed since it was read (op ${index}); no op was applied`, details: { index, id, etag } };
    }
  }
  return { ok: true };
}
