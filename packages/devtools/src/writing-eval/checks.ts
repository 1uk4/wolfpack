/** Script checks of the writing eval: what an output lost compared with its input. A loss is a candidate to look at, not proof. */

const HEDGES = [
  "likely",
  "unlikely",
  "probably",
  "possibly",
  "possible",
  "perhaps",
  "may",
  "might",
  "maybe",
  "could",
  "apparently",
  "presumably",
  "appears",
  "seems",
  "suggests",
  "suspected",
  "suspects?",
  "guess(?:ed)?",
  "uncertain",
  "unsure",
  "unclear",
  "unknown",
  "untested",
  "unchecked",
  "(?:not|isn't|hasn't been|not been) tested",
  "unverified",
  "not verified",
  "not checked",
  "not confirmed",
  "unconfirmed",
  "reported(?! (?:to|back|home)\\b)",
  "reportedly",
  "according to",
  "claims",
  "not sure",
  "believed",
  "assumed",
  "expected to",
  "estimated",
  "approximately",
  "around",
  "roughly",
  "not yet",
];
const HEDGE = new RegExp(`(?<![\\w-])(?:${HEDGES.join("|")})(?![\\w-])`, "gi");
/** The month is not a doubt. */
const hedgesIn = (s: string): string[] => s.replace(/\bMay (?=\d)|(?<=\b(?:in|of|since|until) )May\b|(?<=\d )May\b/g, " ").match(HEDGE) ?? [];

interface LostDoubt {
  sentence: string;
  phrases: string[];
  now: string;
}

export interface TextCheck {
  inputChars: number;
  outputChars: number;
  lostNumbers: string[];
  lostPaths: string[];
  lostNames: string[];
  lostDoubt: LostDoubt[];
}

const uniq = (xs: Iterable<string>) => [...new Set(xs)];
const strip = (t: string) =>
  t
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[ T]\d\d:\d\d(?::[\d.]+Z?)?)?/g, " ")
    .replace(/\b(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\b/g, " ")
    .replace(/\[[orl]\d+\]/g, " ");
const matches = (t: string, re: RegExp) => uniq([...t.matchAll(re)].map((m) => (m[1] ?? m[0]).replace(/[.,:;]+$/, "")));
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Whole token: "45" is not found in "145", nor "CI" in "specific". */
const has = (text: string, token: string) => new RegExp(`(?<![A-Za-z0-9_])(?<!\\d[.,:])${escape(token)}(?![A-Za-z0-9_]|[.,:]\\d)`, "i").test(text);

const NUMBER = /(?<![A-Za-z0-9_])\d+(?:[.,:]\d+)*%?/g;
const PATH = /(?:~|\.{1,2})?\/?[\w@.~-]+(?:\/[\w@.*-]+)+|\b[\w-]+\.(?:ts|tsx|js|mjs|cjs|json|yaml|yml|md|sh|sqlite|log)\b/g;
const NAME = [
  /`([^`\n]{2,80})`/g,
  /\b[a-z]+[A-Z]\w+\b/g,
  /\b\w+_\w+\b/g,
  /\b[A-Z]{2,}\w*\b/g,
  /(?<![\w-])--[a-z][\w-]*/g,
  /(?<![\w/.-])[a-z][a-z0-9]*(?:-[a-z0-9]+)+(?![\w/-])/g,
];
const COMMON = new Set(
  (
    "A An The This That These Those It Its He She They We I You If When While After Before Then Also Not No Yes And But Or So For In On At To Of With From By As Is Are Was Were Be " +
    "Added Add Fixed Fix Now Only Each Every All Some One Two First Next Use Used Run See Set Do Done Make Why What How Where Which Who Note Owner Result New Old Both " +
    "Changed Removed Moved Open Still Until Because Since There Here Its Their Our Any More Most Other Such Same Per Via Never Always Should Must Can Will Would"
  ).split(" "),
);
/** Full names, and single capitalised words that never appear in lower case (so "Console" at a sentence start counts, "Update" usually not). */
function properNames(t: string): string[] {
  return uniq(
    [...t.matchAll(/\b[A-Z][a-z]+\w*(?:[ ][A-Z][a-z]+\w*)*/g)].flatMap((m) => {
      const words = m[0].split(" ");
      while (words.length && COMMON.has(words[0]!)) words.shift();
      if (!words.length) return [];
      if (words.length === 1 && new RegExp(`(?<![A-Za-z])${words[0]!.toLowerCase()}(?![A-Za-z])`).test(t)) return [];
      return [words.join(" ")];
    }),
  );
}

const sentences = (t: string) =>
  t
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
const wordsOf = (s: string) =>
  new Set(
    s
      .replace(HEDGE, " ")
      .toLowerCase()
      .match(/[a-z0-9]{3,}/g) ?? [],
  );

const MIN_SHARED = 3;

/** Each doubtful input sentence whose closest output sentence states the claim without any hedge, or not at all. */
function lostDoubt(input: string, output: string): LostDoubt[] {
  const outs = sentences(output).map((s) => ({ s, words: wordsOf(s) }));
  return sentences(input).flatMap((sentence) => {
    const phrases = hedgesIn(sentence).map((p) => p.toLowerCase());
    if (!phrases.length) return [];
    const words = wordsOf(sentence);
    const scored = outs.flatMap((o) => {
      const shared = [...words].filter((w) => o.words.has(w)).length;
      return shared < Math.min(MIN_SHARED, words.size) ? [] : [{ ...o, share: shared / Math.max(1, Math.min(words.size, o.words.size)) }];
    });
    const close = scored.filter((o) => o.share >= 0.5).sort((a, b) => b.share - a.share);
    if (close[0] && hedgesIn(close[0].s).length) return [];
    return [{ sentence: sentence.slice(0, 240), phrases, now: close[0]?.s.slice(0, 240) ?? "" }];
  });
}

export function checkText(input: string, output: string): TextCheck {
  const inp = strip(input);
  const out = strip(output);
  const gone = (xs: string[]) => xs.filter((x) => !has(out, x));
  return {
    inputChars: input.length,
    outputChars: output.length,
    lostNumbers: gone(matches(inp, NUMBER)),
    lostPaths: gone(matches(inp, PATH)),
    lostNames: gone(uniq([...NAME.flatMap((re) => matches(inp, re)), ...properNames(inp)])),
    lostDoubt: lostDoubt(inp, out),
  };
}

const NOT_PROSE = new Set(["from", "recordLines", "slug", "target", "kind", "group", "id", "mergeTargetId", "sessionTopicId", "action", "sources"]);

export function proseOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(proseOf).filter(Boolean).join("\n");
  if (value && typeof value === "object")
    return Object.entries(value)
      .filter(([k]) => !NOT_PROSE.has(k))
      .map(([, v]) => proseOf(v))
      .filter(Boolean)
      .join("\n");
  return "";
}
