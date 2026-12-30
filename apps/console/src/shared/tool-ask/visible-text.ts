const HIDDEN = /(?! )[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zs}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\u2800]/u;
const BASE = /[\p{L}\p{N}\p{Extended_Pictographic}#*]/u;
const EMOJI_END = /\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*$/u;
const PICTOGRAPH = /^\p{Extended_Pictographic}/u;
const MARKS_MAX = 2;

const escaped = (c: string): string => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`;

const isEmojiGlue = (c: string, before: string, after: string): boolean => {
  if (c === "\u200D") return EMOJI_END.test(before) && PICTOGRAPH.test(after);
  return c === "\uFE0F" && (EMOJI_END.test(before) || (/[\d#*]$/.test(before) && after.startsWith("\u20E3")));
};

export function visible(s: string): string {
  let out = "";
  let based = false;
  let stacked = 0;
  let at = 0;
  for (const c of s) {
    const before = s.slice(Math.max(0, at - 8), at);
    at += c.length;
    if (c === "\\") {
      out += "\\\\";
      based = false;
    } else if (isEmojiGlue(c, before, s.slice(at, at + 2))) out += c;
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
  }
  return out;
}
