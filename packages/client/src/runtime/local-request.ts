/**
 * The one rule for a local /v1 that checks no token (workerd and wolfd): the request must be addressed to a name this server is
 * reached by, and a page sending it must be its own: by Sec-Fetch-Site (a preview proxy keeps Origin), else Origin equal to Host.
 */
import type { IncomingMessage } from "node:http";

const FOREIGN_PAGE = "requests from another page are refused";
const LOOPBACK_NAMES = ["localhost", "127.0.0.1", "[::1]"];

/** A host or address as a Host header / URL spells it: lower case, IPv6 bracketed, IPv4-mapped unwrapped. */
function hostName(h: string): string {
  const s = h.toLowerCase().replace(/^::ffff:(?=\d+\.)/, "");
  return s.includes(":") && !s.startsWith("[") ? `[${s}]` : s;
}

export interface LocalRequestOptions {
  /** The request came over a unix socket, which no browser can open: its Host is not checked. */
  unixSocket?: boolean;
  /** Names or addresses this server is reached by besides loopback (a configured --host, the address connected to). */
  names?: readonly (string | undefined)[];
}

/** Why this request must be refused, or undefined when it may be served. Read from the headers only, never the body. */
export function localRequestRefusal(req: Pick<IncomingMessage, "headers">, o: LocalRequestOptions = {}): string | undefined {
  const names = new Set([...LOOPBACK_NAMES, ...(o.names ?? []).flatMap((n) => (n ? [hostName(n)] : []))]);
  if (!o.unixSocket && !names.has((req.headers.host ?? "").toLowerCase().replace(/:\d+$/, ""))) return "this server is not reached by that Host name";
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined) return site === "same-origin" || site === "none" ? undefined : FOREIGN_PAGE;
  const origin = req.headers.origin;
  if (origin === undefined) return undefined;
  // Compared as written (not URL-normalised), so a configured name matches its own spelling. "null" never matches.
  const page = /^https?:\/\/((\[[^\]]*\]|[^/:[\]@]+)(:\d+)?)$/i.exec(origin);
  const same = page !== null && names.has(page[2]!.toLowerCase()) && page[1]!.toLowerCase() === (req.headers.host ?? "").toLowerCase();
  return same ? undefined : FOREIGN_PAGE;
}
