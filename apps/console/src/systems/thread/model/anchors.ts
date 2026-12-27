// Message anchors. A message is drawn with DOM id `message-<id>`. The console's hash belongs to the router (`#/threads?id=…`),
// so a link to a message carries the anchor in the address query: `#/threads?id=<thread>&at=message-<id>`.

const PREFIX = "message-";

export const messageAnchorId = (messageId: string): string => `${PREFIX}${messageId}`;

/** The message id of an anchor hash (`#message-<id>`); null for an empty id, another hash, or bad percent-encoding. */
export function messageIdFromHash(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw.startsWith(PREFIX) || raw.length === PREFIX.length) return null;
  try {
    return decodeURIComponent(raw.slice(PREFIX.length)) || null;
  } catch {
    return null;
  }
}

/** The message a thread address points at: the `at` query of the router hash. */
export function anchorFromRouteHash(routeHash: string): string | null {
  const q = routeHash.indexOf("?");
  if (q < 0) return null;
  const at = new URLSearchParams(routeHash.slice(q + 1)).get("at");
  return at ? messageIdFromHash(at) : null;
}

/** The link to a message of a thread, as a router hash. */
export const messageLink = (threadId: string, messageId: string): string =>
  `#/threads?id=${encodeURIComponent(threadId)}&at=${encodeURIComponent(messageAnchorId(messageId))}`;

/** Pages earlier by this many at most when looking for an anchored message. */
export const ANCHOR_PAGE_CAP = 20;

export interface RevealPort {
  has(messageId: string): boolean;
  hasMore(): boolean;
  /** Loads one earlier page; resolves to how many messages it added. */
  loadEarlier(): Promise<number>;
}

/** Pages earlier until the message is loaded, nothing more exists, a page adds nothing, or `cap` pages were loaded. */
export async function revealMessage(messageId: string, port: RevealPort, cap: number = ANCHOR_PAGE_CAP): Promise<"found" | "missing"> {
  for (let pages = 0; ; pages++) {
    if (port.has(messageId)) return "found";
    if (pages >= cap || !port.hasMore()) return "missing";
    if ((await port.loadEarlier()) === 0 && !port.hasMore()) return port.has(messageId) ? "found" : "missing";
  }
}
