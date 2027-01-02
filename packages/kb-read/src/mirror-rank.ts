import type { Marks } from "./mirror-passage.js";
export const STOP = new Set(
  (
    "a about all am an and any are as at be been but by can could did do does for from get gets got had happens has have how if in into is it its " +
    "me my no not of on once one or our please should show so some tell than that the their them then there these they this those to us was we " +
    "were what when where which who why will with would you your"
  ).split(" "),
);
const FIELD_WEIGHTS = [5, 3, 1] as const;
const STEM_ONLY = 0.9;
const PREFIX = 0.3;
const PREFIX_MIN = 4;
const PHRASE = 3;
const IDENTIFIER = 2;
const MIN_SHARE = 0.5;
const ENDINGS = ["d", "r", "ed", "er"];
const BASE_MIN = 4;

export interface RankDoc {
  id: string;
  title: string;
  summary: string;
  body: string;
}
interface Indexed {
  doc: RankDoc;
  lower: [title: string, summary: string, body: string];
  fields: Map<string, number>;
  words: Set<string>;
  titlePhrase: string;
}
export interface RankIndex {
  entries: Indexed[];
  df: Map<string, number>;
}

const PLURAL_E = /(?:ch|sh|x|ss|zz|o|us|ias)e$/;
const S_ENDING = /(?:us|ias)$/;
const SEPARATOR = /[^\p{L}\p{N}]+/u;
const HUMP = /(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u;

function singular(word: string): string {
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

function stem(word: string): string {
  let w = singular(word);
  if (w.length > 3 && w.endsWith("ie")) return `${w.slice(0, -2)}y`;
  if (w.length > 3 && PLURAL_E.test(w)) w = w.slice(0, -1);
  return w.length > 3 && S_ENDING.test(w) ? w.slice(0, -1) : w;
}

function forms(raw: string): string[] {
  if (raw.length < 2) return [];
  const parts = raw.split(HUMP);
  const camel = parts.length > 1 ? parts.filter((p) => p.length > 1) : [];
  return [raw, ...camel].map((w) => w.toLowerCase());
}

const words = (text: string): string[] => text.split(SEPARATOR).flatMap(forms);

function identifiers(query: string): string[] {
  const pieces = query.split(/\s+/).map((p) => p.replace(/^[^\p{L}\p{N}_/.]+|^\.{2,}|[^\p{L}\p{N}_]+$/gu, ""));
  const like = (p: string) => /[\p{L}\p{N}_][./_-][\p{L}\p{N}_]|^[/_]|^\.[\p{L}\p{N}]|\p{Ll}\p{Lu}|\p{L}\p{N}|\p{N}\p{L}/u.test(p);
  return [...new Set(pieces.filter((p) => p.length > 1 && like(p) && !/^(?:\p{L}\.)+\p{L}$/u.test(p)).map((p) => p.toLowerCase()))];
}

type Memo = Map<string, Array<[word: string, stem: string]>>;

function indexDoc(doc: RankDoc, memo: Memo): Indexed {
  const texts = [doc.title, doc.summary, doc.body] as const;
  const fields = new Map<string, number>();
  const all = new Set<string>();
  texts.forEach((text, f) => {
    for (const raw of new Set(text.split(SEPARATOR))) {
      let known = memo.get(raw);
      if (!known) memo.set(raw, (known = forms(raw).map((w) => [w, stem(w)])));
      for (const [w, t] of known) {
        all.add(w);
        fields.set(t, (fields.get(t) ?? 0) | (1 << f));
      }
    }
  });
  return {
    doc,
    lower: texts.map((t) => t.toLowerCase()) as Indexed["lower"],
    fields,
    words: all,
    titlePhrase: ` ${words(doc.title).map(stem).join(" ")} `,
  };
}

export function buildRankIndex(docs: Iterable<RankDoc>, previous?: RankIndex): RankIndex {
  const stale = new Map(previous?.entries.map((e) => [e.doc.id, e]));
  const df = new Map(previous?.df);
  const memo: Memo = new Map();
  const entries: Indexed[] = [];
  for (const doc of docs) {
    const old = stale.get(doc.id);
    if (old && old.doc.title === doc.title && old.doc.summary === doc.summary && old.doc.body === doc.body) {
      stale.delete(doc.id);
      entries.push({ ...old, doc });
      continue;
    }
    const e = indexDoc(doc, memo);
    for (const t of e.fields.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    entries.push(e);
  }
  for (const { fields } of stale.values()) {
    for (const t of fields.keys()) {
      const n = df.get(t)! - 1;
      if (n) df.set(t, n);
      else df.delete(t);
    }
  }
  return { entries, df };
}

function otherForms(word: string, indexes: readonly RankIndex[]): string[] {
  const start = singular(word);
  if (start.length < BASE_MIN) return [];
  const stripped = ENDINGS.filter((s) => start.endsWith(s)).map((s) => start.slice(0, -s.length));
  const bases = [start, ...stripped].filter((b) => b.length >= BASE_MIN);
  const own = stem(word);
  const candidates = new Set(bases.flatMap((b) => [b, ...ENDINGS.map((s) => b + s)]).map(stem));
  return [...candidates].filter((t) => t !== own && indexes.some((i) => i.df.has(t)));
}

function longerWords(word: string, indexes: readonly RankIndex[]): string[] {
  const start = singular(word);
  if (start.length < PREFIX_MIN) return [];
  const own = stem(word);
  const found = new Set<string>();
  for (const { df } of indexes) for (const t of df.keys()) if (t !== own && t.length > start.length + 1 && t.startsWith(start)) found.add(t);
  return [...found];
}

interface Ranked {
  doc: RankDoc;
  score: number;
  above: boolean;
}

export function rank(
  query: string,
  indexes: readonly RankIndex[],
  isInside: (doc: RankDoc) => boolean = () => true,
): Record<"inside" | "outside", Ranked[]> & { marks: Marks } {
  const all = words(query);
  const telling = all.filter((w) => !STOP.has(w));
  const terms = new Map((telling.length ? telling : all).map((w) => [stem(w), w]));
  const entries = indexes.flatMap((i) => i.entries);
  const idf = (df: number) => Math.log(1 + entries.length / (1 + df));
  const holding = (matching: string[]) => entries.filter((e) => matching.some((t) => e.fields.has(t))).length;
  const weights = new Map<string, number>();
  const variants = new Map<string, string[]>();
  const prefixes = new Map<string, { longer: string[]; weight: number }>();
  for (const [t, word] of terms) {
    const other = otherForms(word, indexes);
    const df = other.length ? holding([t, ...other]) : indexes.reduce((n, i) => n + (i.df.get(t) ?? 0), 0);
    const longer = longerWords(word, indexes);
    variants.set(t, other);
    if (longer.length) prefixes.set(t, { longer, weight: PREFIX * idf(holding([t, ...longer])) });
    if (df || longer.length) weights.set(t, idf(df || entries.length));
  }
  const fieldSum = (bits: number) => FIELD_WEIGHTS.reduce((n, w, f) => n + (bits & (1 << f) ? w : 0), 0);
  const whole = identifiers(query).map((piece) => {
    const found = new Map<Indexed, number>();
    for (const e of entries) {
      const n =
        e.doc.id.toLowerCase() === piece ? FIELD_WEIGHTS[0] : fieldSum(e.lower.reduce((bits, text, f) => bits | (text.includes(piece) ? 1 << f : 0), 0));
      if (n) found.set(e, n);
    }
    return { piece, found, weight: IDENTIFIER * idf(found.size) };
  });
  const anyBits = (e: Indexed, matching: string[] = []) => matching.reduce((bits, t) => bits | (e.fields.get(t) ?? 0), 0);

  const order = [...terms.keys()];

  const hits = entries.map((e) => {
    let score = 0;
    let matched = 0;
    for (const [t, weight] of weights) {
      const exact = e.fields.get(t) ?? 0;
      const form = anyBits(e, variants.get(t)) & ~exact;
      const prefix = prefixes.get(t);
      const partial = anyBits(e, prefix?.longer) & ~exact & ~form;
      if (exact || form || partial) matched++;
      const own = e.words.has(terms.get(t)!) ? 1 : STEM_ONLY;
      score += (fieldSum(exact) * own + fieldSum(form) * STEM_ONLY) * weight + fieldSum(partial) * (prefix?.weight ?? 0);
    }
    for (let i = 1; i < order.length; i++) {
      const [a, b] = [order[i - 1]!, order[i]!];
      if (e.titlePhrase.includes(` ${a} ${b} `)) score += PHRASE * ((weights.get(a) ?? 0) + (weights.get(b) ?? 0));
    }
    let identified = false;
    for (const { found, weight } of whole) {
      const n = found.get(e);
      if (!n) continue;
      identified = true;
      score += n * weight;
    }
    return { e, score, matched, identified };
  });

  const best = (group: typeof hits): Ranked[] => {
    const need = Math.min(
      Math.ceil(weights.size * MIN_SHARE),
      group.reduce((n, h) => Math.max(n, h.matched), 0),
    );
    return group
      .filter((h) => h.score > 0)
      .map((h) => ({ doc: h.e.doc, score: h.score, above: h.identified || h.matched >= need }))
      .sort((a, b) => Number(b.above) - Number(a.above) || b.score - a.score || a.doc.id.localeCompare(b.doc.id));
  };
  const marks: Marks = (text) => {
    const found = new Map<string, number>();
    const held = new Set(words(text).map(stem));
    for (const [t, weight] of weights) {
      const prefix = prefixes.get(t);
      if (held.has(t) || variants.get(t)?.some((v) => held.has(v))) found.set(t, weight);
      else if (prefix?.longer.some((l) => held.has(l))) found.set(t, prefix.weight);
    }
    const lower = text.toLowerCase();
    for (const { piece, weight } of whole) if (lower.includes(piece)) found.set(piece, weight);
    return found;
  };
  return { inside: best(hits.filter((h) => isInside(h.e.doc))), outside: best(hits.filter((h) => !isInside(h.e.doc))), marks };
}
