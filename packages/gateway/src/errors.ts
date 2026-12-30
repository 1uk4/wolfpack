export type FailureKind =
  | "invalid_config"
  | "refused_address"
  | "private_network"
  | "unreachable"
  | "wrong_key"
  | "forbidden"
  | "redirect"
  | "too_large"
  | "session_lost"
  | "timeout"
  | "aborted"
  | "refused"
  | "server_error"
  | "stale_sign_in"
  | "sign_in_refused"
  | "wrong_address"
  | "wrong_permissions"
  | "no_registration"
  | "needs_sign_in";

/**
 * Never carries a cause or the library's error text: either could hold the key. The service's own words appear only
 * on a failed tool call, capped, key removed, and introduced by "the service said:".
 */
export class GatewayError extends Error {
  override name = "GatewayError";
  constructor(
    readonly kind: FailureKind,
    message: string,
    /** Whether a tool call, or a guarded request, may have left for the service. */
    readonly sent = false,
    /** With `wrong_permissions` after a sign-in: names only. `granted` is undefined when the service sent no list. */
    readonly permissions?: { requested: string[]; granted: string[] | undefined },
  ) {
    super(message);
  }
}
