import type { ConnectionFailureReason } from "./connections.js";

export const SIGN_IN_ANSWER_UNUSABLE = "the sign-in server's token answer cannot be used";
export const SIGN_IN_NOT_SET_UP = "the service's sign-in could not be set up";
export const SIGN_IN_NOT_OPEN = "that sign-in is over; start again";
export const SIGN_IN_UNANSWERED = "The wolf did not answer in time. Sign in again.";

export type SignInFailureCause =
  | {
      kind: "client_refused" | "trouble" | "unusable" | "not_set_up" | "other_address" | "code_spent" | "not_open" | "unanswered";
    }
  | { kind: "refused"; code?: string };

const EXACT = new Map<string, SignInFailureCause>([
  [SIGN_IN_ANSWER_UNUSABLE, { kind: "unusable" }],
  [SIGN_IN_NOT_SET_UP, { kind: "not_set_up" }],
  [SIGN_IN_NOT_OPEN, { kind: "not_open" }],
  [SIGN_IN_UNANSWERED, { kind: "unanswered" }],
  ["the sign-in server cannot register wolfpack right now; try again", { kind: "trouble" }],
  ["that address is from another sign-in", { kind: "other_address" }],
  ["the sign-in code is used or has expired", { kind: "code_spent" }],
]);
const ANSWERED = /^the sign-in (?:server refused the token request|failed) \(([a-z_]{1,40}|HTTP \d{3}|unknown error)\)$/;

function answered(code: string): SignInFailureCause {
  if (code === "invalid_client" || code === "unauthorized_client") return { kind: "client_refused" };
  if (code === "server_error" || code === "temporarily_unavailable" || code === "HTTP 429" || code.startsWith("HTTP 5")) return { kind: "trouble" };
  if (code === "HTTP 200") return { kind: "unusable" };
  return code === "unknown error" ? { kind: "refused" } : { kind: "refused", code };
}

/**
 * What a failed sign-in's message says went wrong; undefined when the reason alone has to do. It is read from `message`
 * because older hubs and consoles refuse a new reason or field, and older wolves already send the gateway's texts.
 */
export function signInFailureCause({ reason, message }: { reason: ConnectionFailureReason; message?: string | undefined }): SignInFailureCause | undefined {
  if (message === undefined || !["sign_in_refused", "not_a_service", "stale_sign_in"].includes(reason)) return undefined;
  const code = ANSWERED.exec(message)?.[1];
  return code === undefined ? EXACT.get(message) : answered(code);
}
