import { V1ErrorEnvelopeSchema, type V1ErrorCode } from "@wolfpack/protocol";

/** Codes the SDK itself raises on top of the wire codes. */
export type V1ClientErrorCode = V1ErrorCode | "unavailable" | "bad_response" | "server_error" | "invalid_local" | "timeout";

/** What an error carries (design 06 §1): the v1 envelope's fields plus the HTTP status. F2-6 refines this class. */
export class V1ClientError extends Error {
  constructor(
    readonly code: V1ClientErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
    readonly requestId?: string,
    readonly status?: number,
    /** The response headers the SDK keeps for retry decisions: lower-case names, `retry-after` today (F2-6). */
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = "V1ClientError";
  }
}

export interface ErrorBody { code: string; message: string; details?: Record<string, unknown>; requestId?: string; headers?: Record<string, string> }

/**
 * THE one place a failed response becomes a typed error (F2-6 seam). `body` is the v1 envelope's `error` object, already normalised
 * by transition.ts when the server answered with a legacy body.
 */
export function errorFromBody(status: number, body: ErrorBody): V1ClientError {
  const known = V1ErrorEnvelopeSchema.shape.error.shape.code.safeParse(body.code);
  const code: V1ClientErrorCode = known.success ? known.data : "server_error";
  return new V1ClientError(code, body.message, body.details, body.requestId, status, body.headers);
}
