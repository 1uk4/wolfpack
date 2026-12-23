import { V1ErrorEnvelopeSchema, type V1ErrorCode } from "@wolfpack/protocol";

/** Codes the SDK itself raises on top of the wire codes. */
export type V1ClientErrorCode = V1ErrorCode | "unavailable" | "bad_response" | "server_error" | "invalid_local" | "timeout";

/** Codes a caller may retry (with the same Idempotency-Key for a write): the request may succeed unchanged later. */
const RETRYABLE: ReadonlySet<string> = new Set(["rate_limited", "machine_offline", "machine_timeout", "timeout"]);

/**
 * What every failed call throws (design 06 §1): the v1 envelope's fields plus the HTTP status. Branch on `code`, or on the
 * subclasses / `isV1Error`. A write that failed carries the `idempotencyKey` it was sent with: pass it back in the per-call
 * options to retry the SAME logical call. The SDK itself never retries (a retry is the caller's decision).
 */
export class V1ClientError extends Error {
  /** The Idempotency-Key the failed write carried; set by the request core. Undefined for a GET. */
  idempotencyKey?: string;
  constructor(
    readonly code: V1ClientErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
    readonly requestId?: string,
    readonly status?: number,
    /** The response headers the SDK keeps for retry decisions: lower-case names, `retry-after` today. */
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = "V1ClientError";
  }
  /** True when the same call may succeed later: 429, machine_offline (503), machine_timeout (504), local timeout. */
  get retryable(): boolean {
    return RETRYABLE.has(this.code);
  }
  /** `Retry-After` in seconds when the hub sent a numeric one. */
  get retryAfterSeconds(): number | undefined {
    const v = this.headers?.["retry-after"];
    const n = v !== undefined && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
    return Number.isFinite(n) ? n : undefined;
  }
}

/** 412: the If-Match etag is stale. Reload (`details.etag` has the current one when the hub sends it) and redo the edit. */
export class PreconditionFailedError extends V1ClientError {
  constructor(message: string, details?: Record<string, unknown>, requestId?: string, status?: number, headers?: Record<string, string>) {
    super("precondition_failed", message, details, requestId, status, headers);
    this.name = "PreconditionFailedError";
  }
}

/** 426: the protocol version or this client is too old for the hub. Retrying cannot help; upgrade. */
export class VersionMismatchError extends V1ClientError {
  constructor(message: string, details?: Record<string, unknown>, requestId?: string, status?: number, headers?: Record<string, string>) {
    super("version_mismatch", message, details, requestId, status, headers);
    this.name = "VersionMismatchError";
  }
}

/** Type guard: is `e` a V1ClientError, optionally of this `code`? */
export function isV1Error(e: unknown, code?: V1ClientErrorCode): e is V1ClientError {
  return e instanceof V1ClientError && (code === undefined || e.code === code);
}

export interface ErrorBody {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  requestId?: string;
  headers?: Record<string, string>;
}

/** Turn what the server sent into a v1 error body. Only the v1 envelope is read; any other shape is a generic `server_error` with the status. */
export function normaliseError(status: number, data: unknown, requestId: string | null, headers: Record<string, string> = {}): ErrorBody {
  const o = (data && typeof data === "object" ? (data as Record<string, unknown>) : {}) as Record<string, unknown>;
  const env = (o.error && typeof o.error === "object" ? o.error : null) as Record<string, unknown> | null;
  const h = Object.keys(headers).length ? { headers } : {};
  if (env && typeof env.code === "string") {
    return {
      code: env.code,
      message: String(env.message ?? ""),
      ...(env.details ? { details: env.details as Record<string, unknown> } : {}),
      requestId: String(env.requestId ?? requestId ?? ""),
      ...h,
    };
  }
  return {
    code: "server_error",
    message: `The server answered HTTP ${status} without saying why. Reload the page and try again.`,
    ...(requestId ? { requestId } : {}),
    ...h,
  };
}

/**
 * THE one place a failed response becomes a typed error. `body` is the v1 envelope's `error` object.
 * A stale If-Match is 412 `precondition_failed`; a 409 `conflict` stays a conflict even when it carries `details.etag` (a queued write).
 */
export function errorFromBody(status: number, body: ErrorBody): V1ClientError {
  const known = V1ErrorEnvelopeSchema.shape.error.shape.code.safeParse(body.code);
  const code: V1ClientErrorCode = known.success ? known.data : "server_error";
  const args = [body.message, body.details, body.requestId, status, body.headers] as const;
  if (code === "precondition_failed") return new PreconditionFailedError(...args);
  if (code === "version_mismatch") return new VersionMismatchError(...args);
  return new V1ClientError(code, ...args);
}
