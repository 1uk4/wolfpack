/**
 * Per-item revision, ETag and `If-Match` (design 02 §1, 06 §1 "ETag"). Wire shape only; F4/F7 implement the counter.
 *
 * - `revision` is a non-negative integer counter on every work item. It is bumped on EVERY write: a content change, a
 *   field change, a stage-only change and a Record append each add one. Today's `etagOfItem` hashes the body only, so a
 *   stage-only change does not alter it; the revision fixes that.
 * - The item's ETag is `<epoch>.<revision>` (decisions/0002-etag-epoch.md; it amends F1c's `"<revision>"`). The epoch changes
 *   when the hub imports a store, so a restored export never matches a pre-restore `If-Match`. Clients treat the ETag as
 *   opaque and echo it; `revision` stays a plain integer field.
 * - A write needs `If-Match` (single item) or a per-op `if_match` (batch). A mismatch is 412 `precondition_failed`
 *   (hubd answers 409 `conflict` until F18).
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

/** The store epoch: 8 lowercase hex chars the hub keeps beside its data and regenerates on import. */
export const EpochSchema = z.string().regex(/^[0-9a-f]{8}$/, "must be 8 lowercase hex chars");

/** The parts of an item ETag. Clients never build one: they echo the string the hub sent. */
export type Etag = { epoch: string; revision: Revision };

/** The ETag / `If-Match` / `if_match` string for an item: `<epoch>.<revision>`, e.g. `3fa9c01b.7`. */
export function formatEtag(epoch: string, revision: number): string {
  return `${EpochSchema.parse(epoch)}.${RevisionSchema.parse(revision)}`;
}

/**
 * The epoch and revision in an ETag or `If-Match` value, or undefined when malformed. A header value may be wrapped in a
 * matching pair of double quotes (accepted and dropped). Weak (`W/`) values never match here: `If-Match` compares strongly. (The hub's `ifMatchOf` strips a `W/` prefix before it gets here, so on the hub path a weak value is compared as if strong; pre-existing, unchanged.)
 */
export function parseEtag(value: string): Etag | undefined {
  const v = value.trim();
  const bare = v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v;
  const m = /^([0-9a-f]{8})\.(0|[1-9]\d{0,15})$/.exec(bare);
  if (!m) return undefined;
  const revision = Number(m[2]);
  return Number.isSafeInteger(revision) ? { epoch: m[1]!, revision } : undefined;
}

/** `If-Match: *` matches any existing item. */
export type IfMatch = { kind: "any" } | { kind: "etag"; epoch: string; revision: Revision };

/** Parse an `If-Match` header holding one value. Lists are not accepted (a write targets one item). Undefined when malformed. */
export function parseIfMatch(header: string): IfMatch | undefined {
  if (header.trim() === "*") return { kind: "any" };
  const etag = parseEtag(header);
  return etag === undefined ? undefined : { kind: "etag", ...etag };
}

/** True when a write carrying `ifMatch` may apply to an item whose ETag is `current`: same epoch and same revision. */
export function ifMatchHolds(ifMatch: IfMatch, current: Etag): boolean {
  return ifMatch.kind === "any" || (ifMatch.epoch === current.epoch && ifMatch.revision === current.revision);
}

/**
 * `details` of a precondition failure, one shape for both forms. Single item: `expected` and `current` (ETag strings) and
 * `etag` (the current one). Batch (batch.ts): `index` and `id` of the first failing op plus the current `etag`. Every field
 * is optional; the writer of each form fills the ones that apply. The status is 412 `precondition_failed` per 06; hubd
 * answers 409 `conflict` with the same `details.etag` until F18.
 */
export const PreconditionFailedDetailsSchema = z
  .object({
    expected: z.string().optional(),
    current: z.string().optional(),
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

export function preconditionFailedDetails(expected: string, current: string): PreconditionFailedDetails {
  return { expected, current, etag: current };
}
