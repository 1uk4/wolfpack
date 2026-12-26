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
