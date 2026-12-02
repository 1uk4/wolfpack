import { CLIENT_HEADER, PROTOCOL_VERSION, PROTOCOL_VERSION_HEADER, parseClientHeader } from "@wolfpack/protocol";

/** Version of this SDK, sent in the default `X-Wolfpack-Client`. Kept as a literal: the SDK reads no package.json (browser-safe). */
export const SDK_VERSION = "0.1.0";

/** The caller's `client` option (`name/semver`) or the default; a malformed value throws at construction. */
export function resolveClientId(client?: string): string {
  const id = client ?? `wolfpack-client/${SDK_VERSION}`;
  if (!parseClientHeader(id)) throw new Error(`client must be name/semver, got "${id}"`);
  return id;
}

/**
 * The ONE place request headers are built (design 06 §1): the caller's own headers, then `Authorization: Bearer` when there is a token,
 * `X-Protocol-Version` and `X-Wolfpack-Client`. Never `X-API-Key`. Both HttpConsoleClient and V1Client use it.
 */
export function buildHeaders(token: string | undefined, clientId: string, own: Record<string, string> = {}): Record<string, string> {
  return { ...own, ...(token ? { Authorization: `Bearer ${token}` } : {}), [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION), [CLIENT_HEADER]: clientId };
}
