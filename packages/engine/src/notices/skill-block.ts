/**
 * The block wolfd puts before the owner's text when it starts with /<skill>: a header carrying the block's length and
 * hash, then exactly that many characters. Skill text is arbitrary, so nothing inside the block is ever parsed: only a
 * header whose length and hash both match is removed, and anything an owner types that merely looks like one stays.
 */
import { createHash } from "node:crypto";

const hashOf = (body: string) => createHash("sha256").update(body).digest("hex").slice(0, 16);

/** The block around `body` ("" when there is none). */
export const skillBlock = (body: string): string => (body ? `[skill-invocation chars=${body.length} sha256=${hashOf(body)}]\n${body}` : "");

/** Superseded notes and notices may still be in front (a note whose card was already closed is not stripped). */
const HEAD =
  /^((?:(?:\(Your pending [^\n]*? question \(call [^\n]*?\) was superseded by this message\.\)\n)+\n|(?:Task|Context) update: [^\n]*\n\n)*)\[skill-invocation chars=(\d+) sha256=([0-9a-f]{16})\]\n/;

/** The message without its skill block. */
export function stripSkillBlock(text: string): string {
  const m = HEAD.exec(text);
  if (!m) return text;
  const end = m[0].length + Number(m[2]);
  if (end > text.length || hashOf(text.slice(m[0].length, end)) !== m[3]) return text;
  return m[1] + text.slice(end);
}
