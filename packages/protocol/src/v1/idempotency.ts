/**
 * Idempotency record (design 06 §1 "Idempotency", 13 §6 Outbox). Wire shape only: F4 generalises the hub's store to it.
 *
 * - Every POST and every batch PATCH (`PATCH /v1/work`) may carry an `Idempotency-Key` request header. The outbox
 *   sends the item's stable id as the key (see `outbox.ts`).
 * - The hub stores, per scope and key: a hash of the request body, the first answer (status and body) and the stored time.
 * - Same scope, same key, same body hash: replay the first answer. Same key, different body: 422 `idempotency_mismatch`.
 * - Retention is a hub setting (`IdempotencySettingsSchema`), 7 days by default. It is never a constant in code that decides.
 * - Pure and node-free: the hub and machines import it from `@wolfpack/protocol`. Hashing the body is the caller's job;
 *   `bodyHash` is `sha256:` plus 64 lower-case hex digits.
 */
import { z } from "zod";
import { V1ErrorEnvelopeSchema } from "./errors.js";

export const IDEMPOTENCY_HEADER = "Idempotency-Key";

/** Retention default from 06 (7 days). A default for the setting only: code that expires records takes the setting's value. */
export const DEFAULT_IDEMPOTENCY_RETENTION_DAYS = 7;

/** The header value: 1 to 255 visible ASCII characters, no spaces. */
export const IdempotencyKeySchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[\x21-\x7e]+$/, "must be visible ASCII without spaces");

export const BodyHashSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/, "must be sha256:<64 hex digits>");

/** Editable hub setting (06: "The period is an editable setting"). */
export const IdempotencySettingsSchema = z.object({ retentionDays: z.number().int().positive().default(DEFAULT_IDEMPOTENCY_RETENTION_DAYS) }).strict();
export type IdempotencySettings = z.infer<typeof IdempotencySettingsSchema>;

/** The first answer, kept so a replay can return it unchanged. */
export const IdempotencyFirstAnswerSchema = z.object({ status: z.number().int().min(100).max(599), body: z.unknown() }).strict();

export const IdempotencyRecordSchema = z
  .object({
    key: IdempotencyKeySchema,
    /** Whose key it is, so two callers never collide. Using the token id (today's store is per token) is F4's choice; the shape only needs a non-empty scope. */
    scope: z.string().min(1),
    bodyHash: BodyHashSchema,
    answer: IdempotencyFirstAnswerSchema,
    /** ISO 8601 time the first answer was stored. Expiry is `storedAt` plus the retention setting. */
    storedAt: z.string().datetime(),
  })
  .strict();
export type IdempotencyRecord = z.infer<typeof IdempotencyRecordSchema>;

/** Body of a 422 `idempotency_mismatch`: the standard v1 envelope. */
export const IdempotencyMismatchErrorSchema = V1ErrorEnvelopeSchema.refine((e) => e.error.code === "idempotency_mismatch", {
  message: "code must be idempotency_mismatch",
});

export type IdempotencyVerdict = "new" | "replay" | "mismatch";

/**
 * Decide what a request with `key` and `bodyHash` means given the stored record for that scope and key (if any).
 * `new`: no record, run the request. `replay`: same body, return `record.answer`. `mismatch`: different body, 422.
 */
export function classifyIdempotency(record: Pick<IdempotencyRecord, "bodyHash"> | undefined, bodyHash: string): IdempotencyVerdict {
  if (!record) return "new";
  return record.bodyHash === bodyHash ? "replay" : "mismatch";
}

/** True when the record is older than the retention setting (a record exactly at the limit is still kept). */
export function isIdempotencyExpired(record: Pick<IdempotencyRecord, "storedAt">, now: Date, retentionDays: number): boolean {
  return now.getTime() - Date.parse(record.storedAt) > retentionDays * 86_400_000;
}
