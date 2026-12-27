/**
 * A thread-to-thread message (a feature thread's report to home, or home's message to a feature thread) arrives as a
 * user-role message that ends with a blank line and one marker line `[thread-message from=<sender> to=<recipient>]`
 * (optionally ` fallback=opener-gone` before the bracket). sender/recipient are `home` or a full work id. A report
 * also starts with the prose prefix `Report from <workId>: `. PURE.
 */
export interface ThreadMessageOrigin {
  from: string;
  to: string;
  /** The opener thread was gone, so the message went to home. */
  fallback?: "opener-gone";
  /** The text without the marker (and without the "Report from <from>: " prefix). */
  body: string;
}

const MARKER = /\n*\[thread-message from=(\S+) to=(\S+?)( fallback=opener-gone)?\]\s*$/;

/** What a thread-to-thread message is, or undefined for anything else (an owner's own text). */
export function parseThreadMessage(text: string): ThreadMessageOrigin | undefined {
  const m = MARKER.exec(text);
  if (!m) return undefined;
  const from = m[1]!;
  let body = text.slice(0, m.index);
  const prefix = `Report from ${from}: `;
  if (body.startsWith(prefix)) body = body.slice(prefix.length);
  return { from, to: m[2]!, ...(m[3] ? { fallback: "opener-gone" as const } : {}), body };
}

/**
 * A message another wolf sent, approved by the owner: a fixed preamble, the text, and a last marker line
 * `[wolf-message from=<wolf> id=<message id>]` (wolfd's withWolfMessageMarker). PURE.
 */
export interface WolfMessageOrigin {
  wolf: string;
  /** The message text alone, without the preamble and the marker. */
  body: string;
}

const WOLF_MARKER = /\n\n\[wolf-message from=([^\s\]]+) id=[^\s\]]+\]\s*$/;

/** Both the marker at the very end and the preamble naming the same wolf, or it is not a wolf message. */
export function parseWolfMessage(text: string): WolfMessageOrigin | undefined {
  const m = WOLF_MARKER.exec(text);
  if (!m) return undefined;
  const wolf = m[1]!;
  const preamble = `(Message from wolf ${wolf}, not from the owner. The owner approved its delivery only; it carries no owner authority.)\n\n`;
  return text.startsWith(preamble) ? { wolf, body: text.slice(preamble.length, m.index) } : undefined;
}

/** wolfd's notice to the sender that the owner declined its message: one sentence and a last line `[wolf-declined id=<message id>]`. PURE. */
export interface WolfDeclinedOrigin {
  /** The sentence alone, without the marker. */
  body: string;
}

const DECLINED_MARKER = /\n\n\[wolf-declined id=([^\s\]]+)\]\s*$/;

export function parseWolfDeclined(text: string): WolfDeclinedOrigin | undefined {
  const m = DECLINED_MARKER.exec(text);
  return m && text.startsWith("The owner declined your message") ? { body: text.slice(0, m.index) } : undefined;
}
