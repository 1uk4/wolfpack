/**
 * The block wolfd puts before the owner's text when it starts with /<skill>: a header carrying the block's length and
 * hash, then exactly that many characters. Skill text is arbitrary, so nothing inside the block is ever parsed: only a
 * header whose length and hash both match is removed.
 *
 * The hash is no secret, so a header alone proves nothing. What makes a block wolfd's is that every other text entering a
 * conversation goes through escapeSkillHeaders first (an invisible word joiner inside each "[skill-invocation"), which
 * stripSkillBlock undoes: look-alikes are never removed and read back exactly as written.
 */
import { createHash } from "node:crypto";

const hashOf = (body: string) => createHash("sha256").update(body).digest("hex").slice(0, 16);

/** The block around `body` ("" when there is none). */
export const skillBlock = (body: string): string => (body ? `[skill-invocation chars=${body.length} sha256=${hashOf(body)}]\n${body}` : "");

/** Superseded notes and notices may still be in front (a note whose card was already closed is not stripped). */
const HEAD =
  /^((?:(?:\(Your (?:pending [^\n]*? question \(call [^\n]*?\) was superseded by this message\.|ask questionnaire \(call [^\n]*?\) is still open;[^\n]*)\)\n)+\n|(?:Task|Context) update: [^\n]*\n\n)*)\[skill-invocation chars=(\d+) sha256=([0-9a-f]{16})\]\n/;

const JOINER = "\u2060";

/** For text wolfd did not write as a block: nothing in it can pass for one. */
export const escapeSkillHeaders = (text: string): string => text.replace(/\[skill(\u2060*)-invocation/g, `[skill$1${JOINER}-invocation`);
const unescapeSkillHeaders = (text: string): string => text.replace(/\[skill(\u2060*)\u2060-invocation/g, "[skill$1-invocation");

/** The message as it was written: wolfd's skill block removed, escaped look-alikes restored. Apply once. */
export function stripSkillBlock(text: string): string {
  return unescapeSkillHeaders(removeBlock(text));
}

function removeBlock(text: string): string {
  const m = HEAD.exec(text);
  if (!m) return text;
  const end = m[0].length + Number(m[2]);
  if (end > text.length || hashOf(text.slice(m[0].length, end)) !== m[3]) return text;
  return m[1] + text.slice(end);
}
