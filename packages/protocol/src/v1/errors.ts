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
  // Added by decision 0106: legacy codes with no v1 equivalent keep their meaning and status.
  engine_error: 502,
  memory_unavailable: 409,
  promote_unavailable: 409,
  kb_unavailable: 409,
  thread_open: 409,
  thread_graduated: 409,
  too_large: 413,
  cost_cap_exceeded: 422,
  request_timeout: 408,
  positions_unreadable: 500,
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

/** Codes a client may retry (the legacy envelope carried this as `retryable`). Apply it to the RESTORED legacy code (details.reason), so memory_busy and thread_running stay not retryable. */
export const V1_RETRYABLE: ReadonlySet<string> = new Set(["busy", "engine_error", "machine_offline", "machine_timeout", "request_timeout", "rate_limited"]);

/** The generic v1 code for a status the hub got with a code it does not know. A status not listed: 4xx invalid_request, anything else engine_error. */
export const GENERIC_CODE_BY_STATUS: Readonly<Record<number, V1ErrorCode>> = {
  400: "invalid_request", 401: "unauthenticated", 403: "forbidden", 404: "not_found", 408: "request_timeout", 409: "conflict", 412: "precondition_failed",
  413: "too_large", 422: "invalid_request", 428: "precondition_required", 429: "rate_limited", 500: "engine_error", 502: "engine_error", 503: "machine_offline", 504: "machine_timeout",
};

/** A v1 error envelope and the status its code carries. `requestId` is fresh per answer. */
export function v1ErrorEnvelope(code: V1ErrorCode, message: string, requestId: string, details?: Record<string, unknown>): { status: number; body: V1ErrorEnvelope } {
  return { status: V1_ERROR_STATUS[code], body: { error: { code, message, ...(details ? { details } : {}), requestId } } };
}

/** The v1 code (and the legacy name kept in `details.reason`) for a code the daemons' `HttpError` still carries. Same name when v1 has it. */
export function v1CodeOfErrorCode(code: string): { code: V1ErrorCode; reason?: string } {
  switch (code) {
    case "unauthorized": return { code: "unauthenticated" };
    case "request_forbidden": return { code: "forbidden", reason: code };
    case "memory_busy": case "thread_running": return { code: "busy", reason: code };
    case "request_pending": return { code: "conflict", reason: code };
    default: return { code: code as V1ErrorCode };
  }
}

/** The v1 envelope for a daemon `HttpError` code: maps the code, keeps the legacy name in `details.reason`. */
export function v1ErrorEnvelopeOf(code: string, message: string, requestId: string, details?: Record<string, unknown>): { status: number; body: V1ErrorEnvelope } {
  const m = v1CodeOfErrorCode(code);
  return v1ErrorEnvelope(m.code, message, requestId, m.reason ? { ...details, reason: m.reason } : details);
}

/** A refused machine command (409 not_sent_*, 504 timeout) is an envelope whose `error.details` is the command result; a plain 200 result is returned as it is. */
export function commandResultOf(body: unknown): unknown {
  const d = (body as { error?: { details?: unknown } } | null)?.error?.details;
  return d && typeof d === "object" && typeof (d as { ok?: unknown }).ok === "boolean" ? d : body;
}
