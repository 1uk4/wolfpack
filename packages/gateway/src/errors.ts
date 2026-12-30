export type FailureKind =
  | "invalid_config"
  | "refused_address"
  | "unreachable"
  | "wrong_key"
  | "forbidden"
  | "redirect"
  | "too_large"
  | "session_lost"
  | "timeout"
  | "aborted"
  | "server_error";

/** Never carries a cause or the library's error text: either could hold the key. */
export class GatewayError extends Error {
  override name = "GatewayError";
  constructor(
    readonly kind: FailureKind,
    message: string,
    /** Whether a tool call had already left for the service. */
    readonly sent = false,
  ) {
    super(message);
  }
}
