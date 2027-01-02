/** Script checks of the writing eval: what an output lost compared with its input. A loss is a candidate to look at, not proof. */

const DOUBT = [
  "likely",
  "unlikely",
  "probably",
  "possibly",
  "may",
  "might",
  "maybe",
  "appears",
  "seems",
  "suspected",
  "suspect",
  "unclear",
  "unknown",
  "untested",
  "not tested",
  "unverified",
  "not verified",
  "not checked",
  "not confirmed",
  "unconfirmed",
  "reported",
  "reportedly",
  "according to",
  "not sure",
  "believed",
  "assumed",
  "expected to",
  "roughly",
  "not yet",
];

export interface TextCheck {
  inputChars: number;
  outputChars: number;
  lostNumbers: string[];
  lostPaths: string[];
  lostNames: string[];
  /** Doubt phrases that occur less often in the output than in the input, with one input sentence that holds each. */
  lostDoubt: Array<{ phrase: string; input: number; output: number; sentence: string }>;
}

const uniq = (xs: Iterable<string>) => [...new Set(xs)];
/** Line refs ([o1], [r2], [l3]) and the prompt's own CAPITAL LABELS are layout, not facts. */
const strip = (t: string) => t.replace(/\[[orl]\d+\]/g, " ").replace(/^(?:===== )?[A-Z]{2,}(?: [A-Z]{2,})*(?= ?[:(=])/gm, " ");
const matches = (t: string, re: RegExp) => uniq([...t.matchAll(re)].map((m) => (m[1] ?? m[0]).replace(/[.,:;]+$/, "")));

const NUMBER = /(?<![A-Za-z0-9_])\d+(?:[.,:]\d+)*%?/g;
const PATH = /(?:~|\.{1,2})?\/?[\w@.~-]+(?:\/[\w@.*-]+)+|\b[\w-]+\.(?:ts|tsx|js|mjs|cjs|json|yaml|yml|md|sh|sqlite|log)\b/g;
/** Backticked spans, identifiers (camelCase, snake_case, ACRONYMS) and capitalised words inside a sentence. */
const NAME = [/`([^`\n]{2,80})`/g, /\b[a-z]+[A-Z]\w+\b/g, /\b\w+_\w+\b/g, /\b[A-Z]{2,}\w*\b/g, /(?<=[a-z,;] )[A-Z][a-z]+\w*/g];

const count = (t: string, phrase: string) => [...t.matchAll(new RegExp(`\\b${phrase}\\b`, "gi"))].length;

export function checkText(input: string, output: string): TextCheck {
  const inp = strip(input);
  const out = strip(output);
  const low = out.toLowerCase();
  const gone = (xs: string[]) => xs.filter((x) => !low.includes(x.toLowerCase()));
  const sentences = inp.split(/(?<=[.!?])\s+|\n+/);
  return {
    inputChars: input.length,
    outputChars: output.length,
    lostNumbers: gone(matches(inp, NUMBER)),
    lostPaths: gone(matches(inp, PATH)),
    lostNames: gone(uniq(NAME.flatMap((re) => matches(inp, re)))),
    lostDoubt: DOUBT.flatMap((phrase) => {
      const i = count(inp, phrase);
      const o = count(out, phrase);
      if (o >= i) return [];
      const sentence = sentences.find((s) => count(s, phrase)) ?? "";
      return [{ phrase, input: i, output: o, sentence: sentence.trim().slice(0, 240) }];
    }),
  };
}

const NOT_PROSE = new Set(["from", "recordLines", "slug", "target", "kind", "group", "id", "mergeTargetId", "sessionTopicId", "action"]);

/** The prose of a structured output: every string value except ids, refs and enum fields. */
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
