import { connectService, guardedRequester } from "@wolfpack/gateway";
import type { ConnectionsOptions } from "./connections.js";
import { GOOGLE_ORIGINS } from "./google.js";
import { systemOAuth } from "./sign-ins.js";

export function systemServices(): Pick<ConnectionsOptions, "connect" | "oauth" | "requester"> {
  return { connect: connectService, oauth: systemOAuth, requester: guardedRequester({ allowedOrigins: [...GOOGLE_ORIGINS] }) };
}
