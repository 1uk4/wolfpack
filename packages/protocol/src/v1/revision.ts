/**
 * Per-item revision, ETag and `If-Match` (design 02 §1, 06 §1 "ETag"). Wire shape only; F4/F7 implement the counter.
 *
 * - `revision` is a non-negative integer counter on every work item. It is bumped on EVERY write: a content change, a
 *   field change, a stage-only change and a Record append each add one. Today's `etagOfItem` hashes the body only, so a
 *   stage-only change does not alter it; the revision fixes that.
 * - The item's ETag derives only from its revision: `"<revision>"` (a strong, quoted decimal). Nothing else feeds it.
 * - A write needs `If-Match` (single item) or a per-op `if_match` (batch). A mismatch is 412 `precondition_failed`.
 * - A list's ETag is NOT the revision: it stays the page hash (`collectionEtag`, pagination.ts).
 * - `revision` is not on `WorkItem` in `@wolfpack/work` yet (that package has no zod and no revision). The wire schema
 *   lives here; adding the field to `WorkItem` is F7's job. Do not declare a second revision type elsewhere.
 */
import { z } from "zod";
import { V1ErrorEnvelopeSchema } from "./errors.js";

export const IF_MATCH_HEADER = "If-Match";

/** The per-item counter. Its starting value is F4's call (02 §1 does not pin it); the shape only fixes the type. Safe integers only. */
export const RevisionSchema = z.number().int().nonnegative().refine(Number.isSafeInteger, "must be a safe integer");
export type Revision = z.infer<typeof RevisionSchema>;

/** The `If-Match` / `if_match` / `ETag` string for a revision. */
export function formatEtag(revision: number): string {
  return `"${RevisionSchema.parse(revision)}"`;
}

/** The revision in an ETag or `If-Match` value, or undefined when malformed. Weak (`W/`) values never match: `If-Match` compares strongly. */
export function parseEtag(value: string): Revision | undefined {
  const m = /^"(0|[1-9]\d{0,15})"$/.exec(value.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** `If-Match: *` matches any existing item. */
export type IfMatch = { kind: "any" } | { kind: "revision"; revision: Revision };

/** Parse an `If-Match` header holding one value. Lists are not accepted (a write targets one item). Undefined when malformed. */
export function parseIfMatch(header: string): IfMatch | undefined {
  if (header.trim() === "*") return { kind: "any" };
  const revision = parseEtag(header);
  return revision === undefined ? undefined : { kind: "revision", revision };
}

/** True when a write carrying `ifMatch` may apply to an item at `current`. */
export function ifMatchHolds(ifMatch: IfMatch, current: Revision): boolean {
  return ifMatch.kind === "any" || ifMatch.revision === current;
}

/**
 * `details` of a 412 `precondition_failed`, one shape for both forms. Single item: `expected`, `current` and `etag`.
 * Batch (batch.ts): `index` and `id` of the first failing op plus the current `etag`. Every field is optional; the
 * writer of each form fills the ones that apply.
 */
export const PreconditionFailedDetailsSchema = z
  .object({
    expected: RevisionSchema.optional(),
    current: RevisionSchema.optional(),
    etag: z.string().optional(),
    index: z.number().int().nonnegative().optional(),
    id: z.string().min(1).optional(),
  })
  .strict();
export type PreconditionFailedDetails = z.infer<typeof PreconditionFailedDetailsSchema>;

/** The v1 envelope with code `precondition_failed`; `details`, when present, must match `PreconditionFailedDetailsSchema`. */
export const PreconditionFailedErrorSchema = V1ErrorEnvelopeSchema.refine((e) => e.error.code === "precondition_failed", {
  message: "code must be precondition_failed",
}).refine((e) => e.error.details === undefined || PreconditionFailedDetailsSchema.safeParse(e.error.details).success, {
  message: "details must match PreconditionFailedDetailsSchema",
  path: ["error", "details"],
});

export function preconditionFailedDetails(expected: Revision, current: Revision): PreconditionFailedDetails {
  return { expected, current, etag: formatEtag(current) };
}
