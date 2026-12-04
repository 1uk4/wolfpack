/**
 * The /v1 error contract (design 06 §1 "Errors", 07 §2 exit codes). Additive: the hub keeps its own envelope
 * (`ErrorEnvelopeSchema`, `ERROR_HTTP_STATUS` in schemas.ts) until F18.
 */
import { z } from "zod";

/** Every /v1 error code mapped to exactly one HTTP status. Clients branch on `code`, never on status. */
export const V1_ERROR_STATUS = {
  invalid_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  gate_required: 403,
  not_found: 404,
  assignee_busy: 409,
  /** knowledge.enabled is off: contributions and graduation are refused (design 09 §11). Reads keep working. */
  knowledge_disabled: 409,
  conflict: 409,
  // Today's 409s that stay (06 §1).
  busy: 409,
  thread_closed: 409,
  preview_stale: 409,
  precondition_failed: 412,
  precondition_required: 428,
  not_ready: 422,
  idempotency_mismatch: 422,
  version_mismatch: 426,
  rate_limited: 429,
  /** A feature needs a setting that is not set (the speech-to-text key). */
  not_configured: 409,
  machine_offline: 503,
  machine_timeout: 504,
} as const;

export type V1ErrorCode = keyof typeof V1_ERROR_STATUS;
export const V1_ERROR_CODES = Object.keys(V1_ERROR_STATUS) as [V1ErrorCode, ...V1ErrorCode[]];
export const V1ErrorCodeSchema = z.enum(V1_ERROR_CODES);

export const V1ErrorEnvelopeSchema = z
  .object({
    error: z
      .object({
        code: V1ErrorCodeSchema,
        message: z.string(),
        details: z.record(z.string(), z.unknown()).optional(),
        requestId: z.string().min(1),
      })
      .strict(),
  })
  .strict();
export type V1ErrorEnvelope = z.infer<typeof V1ErrorEnvelopeSchema>;

/** `details` of a 503 `machine_offline`: what the hub knows about the machine's presence. */
export const MachineOfflineDetailsSchema = z.object({ presence: z.string() }).passthrough();

export function v1ErrorStatus(code: V1ErrorCode): number {
  return V1_ERROR_STATUS[code];
}

/**
 * Compat table, old (today's hub) to new. All changes land at the F18 cutover, with no alias window.
 * `kind: "renamed"` = same condition, new code; `"restatused"` = same code, new status; `"recoded"` = code and status change;
 * `"dropped"` = the old code goes away; `"removed"` = a wire feature goes away.
 */
export const V1_COMPAT = [
  { old: "unauthorized", oldStatus: 401, kind: "renamed", now: "unauthenticated", note: "Renamed at cutover." },
  { old: "not_ready", oldStatus: 409, kind: "restatused", now: "not_ready", note: "Status 409 becomes 422 at cutover." },
  { old: "conflict (If-Match mismatch, details.etag)", oldStatus: 409, kind: "recoded", now: "precondition_failed", note: "A stale If-Match is 412 at cutover. No alias window (owner decision). A claim conflict stays 409 conflict." },
  { old: "stale_revision", oldStatus: null, kind: "dropped", now: null, note: "Dropped: a stale If-Match is 412. Revisit only if outbox replay (13) shows it needs its own code." },
  { old: "X-API-Key header", oldStatus: null, kind: "removed", now: null, note: "Only Authorization: Bearer; /v1/workapi is gone (F7-11)." },
  { old: "holder_busy", oldStatus: null, kind: "dropped", now: "assignee_busy", note: "Never existed in code; assignee_busy is new." },
] as const;

/** CLI exit codes (07 §2). */
export const CLI_EXIT = {
  ok: 0,
  other: 1,
  usage: 2,
  not_found: 3,
  auth: 4,
  conflict: 5,
  not_ready: 6,
  gate_required: 7,
  machine_offline: 8,
  upgrade_required: 9,
} as const;

const EXIT_BY_CODE: Partial<Record<V1ErrorCode, number>> = {
  not_found: CLI_EXIT.not_found,
  unauthenticated: CLI_EXIT.auth,
  forbidden: CLI_EXIT.auth,
  conflict: CLI_EXIT.conflict,
  precondition_failed: CLI_EXIT.conflict,
  assignee_busy: CLI_EXIT.conflict,
  not_ready: CLI_EXIT.not_ready,
  gate_required: CLI_EXIT.gate_required,
  machine_offline: CLI_EXIT.machine_offline,
  version_mismatch: CLI_EXIT.upgrade_required,
};

/** Exit code for an error code; everything 07 §2 does not name is 1. */
export function cliExitCode(code: V1ErrorCode): number {
  return EXIT_BY_CODE[code] ?? CLI_EXIT.other;
}
