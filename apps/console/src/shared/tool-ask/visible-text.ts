const HIDDEN = /(?! )[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zs}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\u2800]/u;
const BASE = /[\p{L}\p{N}\p{Extended_Pictographic}#*]/u;
const EMOJI = emojiPatternIfSupported();
const MARKS_MAX = 2;

const escaped = (c: string): string => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`;

function emojiPatternIfSupported(): RegExp | undefined {
  try {
    return new RegExp("\\p{RGI_Emoji}", "gv");
  } catch {
    return undefined;
  }
}

function emojiGlue(s: string): Set<number> {
  const kept = new Set<number>();
  if (!EMOJI) return kept;
  for (const { 0: emoji, index } of s.matchAll(EMOJI))
    for (let i = 0; i < emoji.length; i++) if (emoji[i] === "\u200D" || emoji[i] === "\uFE0F") kept.add(index + i);
  return kept;
}

export const visible = (s: string): string => spelledOut(s, false);
export const visibleEscaped = (s: string): string => spelledOut(s, true);

function spelledOut(s: string, backslashesEscaped: boolean): string {
  let out = "";
  let based = false;
  let stacked = 0;
  let at = 0;
  const glue = emojiGlue(s);
  for (const c of s) {
    if (c === "\\") {
      out += backslashesEscaped ? c : "\\\\";
      based = false;
    } else if (glue.has(at)) out += c;
    else if (HIDDEN.test(c)) {
      out += escaped(c);
      based = false;
    } else if (/\p{M}/u.test(c)) {
      if (/[\p{Mn}\p{Me}]/u.test(c)) stacked++;
      out += based && stacked <= MARKS_MAX ? c : escaped(c);
    } else {
      out += c;
      based = BASE.test(c);
      stacked = 0;
    }
    at += c.length;
  }
  return out;
}
