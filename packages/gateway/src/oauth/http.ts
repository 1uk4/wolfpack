import { isIP } from "node:net";
import { classifyAddress } from "../addresses.js";
import { GatewayError } from "../errors.js";
import { guardedRequesterOn, type GuardedRequest, type GuardedResponse } from "../guarded-fetch.js";
import type { Network } from "../network.js";
import type { Limits } from "./types.js";

const MAX_BYTES = 256 * 1024;

export interface Ask extends Limits {
  network: Network;
  approvedPrivateOrigin?: string | undefined;
  serviceOrigin?: string;
}

export async function ask(
  { network, approvedPrivateOrigin, serviceOrigin, timeoutMs, signal }: Ask,
  request: Pick<GuardedRequest, "method" | "url" | "headers" | "body">,
): Promise<GuardedResponse> {
  const origin = new URL(request.url).origin;
  const send = guardedRequesterOn(network, {
    allowedOrigins: [origin],
    approvedPrivateOrigin: approvedPrivateOrigin === origin ? origin : undefined,
  });
  try {
    return await send({ ...request, maxResponseBytes: MAX_BYTES, timeoutMs, signal });
  } catch (error) {
    // The owner is offered to approve a private network, but only the service itself can be approved.
    if (error instanceof GatewayError && error.kind === "private_network" && origin !== serviceOrigin)
      throw new GatewayError("refused_address", "the sign-in server is on a private network");
    throw error;
  }
}

export function safeAddress(value: unknown, approvedPrivateOrigin: string | undefined): string {
  const refused = () => unusable("the sign-in server gave an address that cannot be used");
  if (typeof value !== "string" || value.includes("#") || !URL.canParse(value)) throw refused();
  const url = new URL(value);
  const secure = url.protocol === "https:" || (url.protocol === "http:" && url.origin === approvedPrivateOrigin);
  if (!secure || url.username || url.password) throw refused();
  return value;
}

/** An address the owner's own browser is sent to: our request guard never sees it. */
export function browserAddress(value: unknown, approvedPrivateOrigin: string | undefined): string {
  const address = safeAddress(value, approvedPrivateOrigin);
  const { origin, hostname } = new URL(address);
  if (origin === approvedPrivateOrigin) return address;
  const host = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || (isIP(host) && classifyAddress(host) !== "public"))
    throw new GatewayError("refused_address", "the sign-in address points at a private machine");
  return address;
}

export function objectIn(body: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(body);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v) => typeof v === "string") : []);

export const unusable = (what: string, sent = false) => new GatewayError("server_error", what, sent);

const CODES = new Set([
  "access_denied",
  "invalid_client",
  "invalid_client_metadata",
  "invalid_grant",
  "invalid_redirect_uri",
  "invalid_request",
  "invalid_scope",
  "invalid_target",
  "server_error",
  "temporarily_unavailable",
  "unauthorized_client",
  "unsupported_grant_type",
  "unsupported_response_type",
  "unsupported_token_type",
]);

export const knownCode = (value: unknown): string | undefined => (typeof value === "string" && CODES.has(value) ? value : undefined);
