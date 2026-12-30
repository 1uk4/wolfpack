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

function reasonOf({ kind, message }: GatewayError): ConnectionFailureReason {
  switch (kind) {
    case "invalid_config":
    case "wrong_key":
    case "forbidden":
      return "rejected_key";
    case "unreachable":
    case "timeout":
    case "aborted":
      return "unreachable";
    case "refused_address":
      // The gateway has one kind for every refused address; only the message tells the approvable case apart.
      return message.includes("private network that was not approved") ? "private_network" : "address_refused";
    default:
      return "not_a_service";
  }
}
