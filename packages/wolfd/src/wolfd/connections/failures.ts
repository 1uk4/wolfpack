import { GatewayError } from "@wolfpack/gateway";
import type { ConnectionFailureReason } from "@wolfpack/protocol";

export interface Failure {
  reason: ConnectionFailureReason;
  message: string;
}

export function failureOf(error: unknown): Failure {
  if (!(error instanceof GatewayError)) return { reason: "not_a_service", message: "the service's answer could not be used" };
  // The gateway writes these messages itself; only a failed tool call quotes the service, and says so.
  return { reason: reasonOf(error), message: error.message.slice(0, 400) };
}

function reasonOf({ kind }: GatewayError): ConnectionFailureReason {
  switch (kind) {
    case "invalid_config":
    case "wrong_key":
    case "forbidden":
      return "rejected_key";
    case "unreachable":
    case "timeout":
    case "aborted":
      return "unreachable";
    case "private_network":
      return "private_network";
    case "refused_address":
      return "address_refused";
    case "stale_sign_in":
    case "sign_in_refused":
    case "wrong_address":
    case "wrong_permissions":
    case "no_registration":
      return kind;
    case "needs_sign_in":
      return "sign_in_refused";
    default:
      return "not_a_service";
  }
}
