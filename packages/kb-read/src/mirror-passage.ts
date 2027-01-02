import type { EntryLine } from "./mirror.js";

export type Marks = (text: string) => Map<string, number>;

const SENTENCE_MAX = 240;
const UNIT_MAX = 4000;
const SHORT_SUMMARY = 120;
const GROWTH = 4 / 3;
const PASSAGE_PREFIX = "  > ";

const LIST_ITEM = /^(\s*)(?:[-*+]|\d{1,3}[.)])\s+(.*)$/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}(#{1,6})(?:\s|$)/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-*:?\s*)+$/;
const RULE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|=+\s*)$/;
const UNDERLINE = /^\s{0,3}(?:=+|-{3,})\s*$/;
const SENTENCE_END =
  / (?<=[.!?]["')\]*_`]{0,4} )(?<!(?:(?<![\p{L}\p{N}])(?:\p{Lu}\p{L}{0,2}|\p{L}|\p{N}+|Sept|Prof|Capt|Miss|Messrs|vs|cf|etc|approx|incl|max|min)\.) )(?=["'“‘(\[*_`]{0,4}\p{Lu})/u;
const INLINE_LIST = /: ?["*_]{0,3}\(?1[.)] /;
const BARE_REFERENCE = /^["'(*_]*(?:It|This|That|These|Those|They)\b/;
const QUALIFIER = /^["'“‘(\[*_`]{0,4}(?:But|Only|Unless|Except|However)\b/;
const NEGATION = /\b(?:no|not|never|none|nor|neither|cannot|without|only|wrong|dont|banned|avoid\w*|forbid\w*|prohibit\w*|reject\w*|disallow\w*)\b|n['’]t\b/i;

function units(body: string): string[] {
  const out: string[] = [];
  let open: string[] = [];
  let fence = "";
  let table = false;
  let list = false;
  let listNegated = false;
  let headingNegated = 7;
  let leadIn = "";
  let items: { indent: number; negated: boolean }[] = [];
  let first = false;
  const flush = () => {
    if (!open.length) return;
    const text = open.join(" ").replace(/\s+/g, " ").trim();
    open = [];
    const parents = first ? items.slice(0, -1) : items;
    const underNegation = list ? listNegated || parents.some((i) => i.negated) : leadIn.endsWith(":") && NEGATION.test(leadIn);
    const negated = headingNegated < 7 || underNegation;
    if (!negated && text.length <= UNIT_MAX) out.push(text);
    const item = items.at(-1);
    if (!list) leadIn = text;
    else if (item) item.negated ||= NEGATION.test(text);
    first = false;
  };
  for (const line of body.replace(/<!--[\s\S]*?(?:-->|$)/g, "").split(/\r?\n/)) {
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence)) fence = "";
      continue;
    }
    if (mark) {
      flush();
      fence = mark;
      continue;
    }
    const text = line
      .replace(/^\s*(?:>\s?)+/, "")
      .replace(/(?<=\S)\s+/g, " ")
      .replace(/^\s{5,}/, "    ");
    if (!text.trim()) {
      flush();
      table = false;
      continue;
    }
    if (table) continue;
    const underlined = open.length > 0 && !list && UNDERLINE.test(text);
    const level = underlined ? (text.includes("=") ? 1 : 2) : HEADING.exec(text)?.[1]?.length;
    if (TABLE_RULE.test(text) && text.includes("|")) {
      open = [];
      table = true;
    } else if (level) {
      const title = underlined ? open.join(" ") : text;
      if (underlined) open = [];
      flush();
      if (level <= headingNegated) headingNegated = NEGATION.test(title) ? level : 7;
      list = false;
      leadIn = "";
    } else if (RULE.test(text) || text.trimStart().startsWith("|")) {
      flush();
    } else {
      const item = LIST_ITEM.exec(text);
      if (item) {
        flush();
        if (!list) {
          listNegated = NEGATION.test(leadIn);
          items = [];
          leadIn = "";
        }
        const indent = item[1]!.length;
        items = items.filter((i) => i.indent < indent);
        items.push({ indent, negated: false });
        list = first = true;
        open = [item[2]!];
      } else if (!open.length && /^(?: {4}|\t)/.test(text) && !list) {
        continue;
      } else {
        if (!open.length && !/^\s/.test(text)) list = false;
        open.push(text.trim());
      }
    }
  }
  flush();
  return out;
}

const opens = (s: string, open: string, close: string): boolean => s.split(open).length > s.split(close).length;

const unbalanced = (s: string): boolean =>
  s.split("`").length % 2 === 0 || s.split('"').length % 2 === 0 || opens(s, "(", ")") || opens(s, "[", "]") || opens(s, "“", "”");

function sentences(unit: string): string[] {
  if (INLINE_LIST.test(unit)) return [unit];
  const out: string[] = [];
  for (const piece of unit.split(SENTENCE_END)) {
    const last = out.at(-1);
    if (last !== undefined && unbalanced(last)) out[out.length - 1] = `${last} ${piece}`;
    else out.push(piece);
  }
  return out;
}

const total = (marked: Iterable<[string, number]>): number => [...marked].reduce((n, [, w]) => n + w, 0);

function passage(body: string, marks: Marks, hidden: ReadonlySet<string>): string | undefined {
  let best: { text: string; score: number; fresh: number } | undefined;
  for (const unit of units(body)) {
    const all = sentences(unit);
    all.forEach((sentence, i) => {
      const bare = BARE_REFERENCE.test(sentence);
      if (bare && (i === 0 || BARE_REFERENCE.test(all[i - 1]!))) return;
      let end = i + 1;
      while (end < all.length && QUALIFIER.test(all[end]!)) end++;
      const text = all.slice(bare ? i - 1 : i, end).join(" ");
      if (text.length > SENTENCE_MAX || text.endsWith(":")) return;
      const found = marks(text);
      const score = total(found);
      const fresh = total([...found].filter(([k]) => hidden.has(k)));
      if (!fresh) return;
      if (!best || score > best.score || (score === best.score && fresh > best.fresh)) best = { text, score, fresh };
    });
  }
  return best?.text;
}

function shorten(summary: string): string {
  if (summary.length <= SHORT_SUMMARY) return summary;
  const all = sentences(summary);
  if (!/(?<!\.\.)[.!?]["')\]*_`]{0,4}$/.test(all.at(-1)!)) all.pop();
  return all.join(" ") || summary;
}

const size = (fields: ReadonlyArray<string | undefined>): number => fields.filter((f) => f !== undefined).join(" | ").length + 1;
const lineSize = (e: EntryLine): number => size([e.id, e.title, e.summary, e.section]) + (e.passage ? PASSAGE_PREFIX.length + e.passage.length + 1 : 0);

export function passageLine(text: string): string {
  return PASSAGE_PREFIX + text;
}

export function addPassages(hits: ReadonlyArray<{ line: EntryLine; body: string }>, marks: Marks): EntryLine[] {
  const budget = hits.reduce((n, { line }) => n + size([line.id, line.title, line.summary]), 0) * GROWTH;
  let used = hits.reduce((n, { line }) => n + lineSize(line), 0);
  return hits.map(({ line, body }) => {
    if (used >= budget) return line;
    const visible = marks(`${line.title}\n${line.summary}`);
    const hidden = new Set([...marks(body).keys()].filter((k) => !visible.has(k)));
    const text = hidden.size ? passage(body, marks, hidden) : undefined;
    if (!text) return line;
    const withText = { ...line, summary: shorten(line.summary), passage: text };
    const cost = lineSize(withText) - lineSize(line);
    if (used + cost > budget) return line;
    used += cost;
    return withText;
  });
}
