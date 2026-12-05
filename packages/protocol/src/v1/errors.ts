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

/**
 * Decision 0106: today's legacy code to its v1 code. Where a v1 code means the same, the legacy name is kept in `details.reason`.
 * Codes absent from this table are the same name in v1. THE one mapping table; the hub, the relay and the clients import it.
 */
export const LEGACY_TO_V1_CODE: Readonly<Record<string, { code: V1ErrorCode; reason?: string }>> = {
  unauthorized: { code: "unauthenticated" },
  request_forbidden: { code: "forbidden", reason: "request_forbidden" },
  memory_busy: { code: "busy", reason: "memory_busy" },
  thread_running: { code: "busy", reason: "thread_running" },
  request_pending: { code: "conflict", reason: "request_pending" },
};

/** Codes a client may retry (the legacy envelope carried this as `retryable`). Apply it to the RESTORED legacy code (details.reason), so memory_busy and thread_running stay not retryable. */
export const V1_RETRYABLE: ReadonlySet<string> = new Set(["busy", "engine_error", "machine_offline", "machine_timeout", "request_timeout", "rate_limited"]);

/** The generic v1 code for a status the hub got with a code it does not know. A status not listed: 4xx invalid_request, anything else engine_error. */
export const GENERIC_CODE_BY_STATUS: Readonly<Record<number, V1ErrorCode>> = {
  400: "invalid_request", 401: "unauthenticated", 403: "forbidden", 404: "not_found", 408: "request_timeout", 409: "conflict", 412: "precondition_failed",
  413: "too_large", 422: "invalid_request", 428: "precondition_required", 429: "rate_limited", 500: "engine_error", 502: "engine_error", 503: "machine_offline", 504: "machine_timeout",
};

/**
 * Any error body the hub or a worker may still produce (flat legacy `{code, message, retryable?, details?}`, `{error: string, code?, details?}`,
 * a v1 envelope) as a v1 envelope plus its status. An unknown code or a body with no code keeps the incoming status and takes the generic code for it.
 */
export function toV1ErrorBody(status: number, body: unknown, requestId: string): { status: number; body: V1ErrorEnvelope } {
  const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const inner = o.error && typeof o.error === "object" ? (o.error as Record<string, unknown>) : undefined;
  const src = inner ?? o;
  const rawCode = typeof src.code === "string" ? src.code : "";
  const message = typeof src.message === "string" ? src.message : typeof o.error === "string" ? o.error : `HTTP ${status}`;
  let details = src.details && typeof src.details === "object" ? ({ ...(src.details as Record<string, unknown>) } as Record<string, unknown>) : undefined;
  const mapped = LEGACY_TO_V1_CODE[rawCode];
  let code: V1ErrorCode;
  if (mapped) {
    code = mapped.code;
    if (mapped.reason) details = { ...details, reason: mapped.reason };
  } else if (rawCode in V1_ERROR_STATUS) code = rawCode as V1ErrorCode;
  else {
    // An unknown code keeps the incoming status; the generic code for that status is picked from a fixed table (never by object order).
    code = GENERIC_CODE_BY_STATUS[status] ?? (status >= 500 ? "engine_error" : "invalid_request");
    return { status, body: { error: { code, message, ...(details ? { details } : {}), requestId } } };
  }
  // A relayed engine_error 503 was a machine that is not reachable.
  if (code === "engine_error" && status === 503) code = "machine_offline";
  return { status: V1_ERROR_STATUS[code], body: { error: { code, message, ...(details ? { details } : {}), requestId } } };
}

/** A refused machine command (409 not_sent_*, 504 timeout) is an envelope whose `error.details` is the command result; a plain 200 result is returned as it is. */
export function commandResultOf(body: unknown): unknown {
  const d = (body as { error?: { details?: unknown } } | null)?.error?.details;
  return d && typeof d === "object" && typeof (d as { ok?: unknown }).ok === "boolean" ? d : body;
}
