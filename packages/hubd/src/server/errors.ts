import { V1_ERROR_STATUS, type V1ErrorCode } from "@wolfpack/protocol";

/** An error with a v1 protocol code; the server turns it into the v1 error envelope. */
export class HubError extends Error {
  constructor(
    readonly code: V1ErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super(message);
  }
}

/** A refusal for lack of role or authority: `forbidden`, with `details.reason: "request_forbidden"` so a client can tell it from other 403s. */
export const requestForbidden = (message: string): HubError => new HubError("forbidden", message, { reason: "request_forbidden" });

/** The v1 error body (without `requestId`, which the writer stamps) and its status, for a code and message. */
export function v1Error(
  code: V1ErrorCode,
  message: string,
  details?: Record<string, unknown>,
): { status: number; body: { error: { code: V1ErrorCode; message: string; details?: Record<string, unknown> } } } {
  return { status: V1_ERROR_STATUS[code], body: { error: { code, message, ...(details ? { details } : {}) } } };
}
