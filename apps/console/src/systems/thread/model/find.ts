// Find in a thread: literal matching with UTF-16 offsets, wrap-around stepping, and the match list of the loaded messages.
// Pure. The DOM side (highlights) is in find-dom.ts; the bar is views/find-bar.tsx.
import { parseSubagentMessage } from "./subagent-message";
import { handoffCardText } from "./handoff";
import { parseHandoffNotice, parseThreadMessage, parseToolOutcome, parseWolfDeclined, parseWolfMessage } from "./thread-message";
import { renderItems, toolEntryOf } from "./tool-rows";
import type { ViewMessage } from "./view-types";

export interface TextRange {
  start: number;
  end: number;
}

/**
 * Every non-overlapping occurrence of `q` in `text`, literal and case-insensitive. Offsets are UTF-16 indexes into `text` as
 * given: the text is folded one code point at a time and each folded unit remembers the code point it came from, so a letter
 * whose lower case is longer (İ) cannot shift later matches.
 */
export function findTextMatches(text: string, q: string): TextRange[] {
  if (q === "") return [];
  const needle = q.toLowerCase();
  let folded = "";
  const from: number[] = []; // folded index -> UTF-16 start of its code point
  const to: number[] = []; // folded index -> UTF-16 end of its code point
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i)!;
    const len = cp > 0xffff ? 2 : 1;
    const lower = text.slice(i, i + len).toLowerCase();
    for (let k = 0; k < lower.length; k++) {
      from.push(i);
      to.push(i + len);
    }
    folded += lower;
    i += len;
  }
  const out: TextRange[] = [];
  let at = 0;
  while (at <= folded.length - needle.length) {
    const hit = folded.indexOf(needle, at);
    if (hit < 0) break;
    const last = hit + needle.length - 1;
    const onBoundary = (hit === 0 || from[hit] !== from[hit - 1]) && (last === folded.length - 1 || to[last] !== to[last + 1] || from[last] !== from[last + 1]);
    if (!onBoundary) {
      at = hit + 1;
      continue;
    }
    out.push({ start: from[hit]!, end: to[last]! });
    at = hit + needle.length;
  }
  return out;
}

/** The next index after `i` of `n`, wrapping around; -1 when there is nothing to step through. */
export function stepMatch(i: number, n: number, dir: 1 | -1): number {
  if (n <= 0) return -1;
  return (((i + dir) % n) + n) % n;
}

/** What has to be open for a match to be seen: a reasoning or delivery block, or the tool group and row that hold it (outer first). */
export type FindContainer = { kind: "reasoning" | "delivery"; key: string } | { kind: "tool"; keys: string[] };

export interface FindMatch {
  messageId: string;
  /** Which occurrence this is among those of its message, in reading order. */
  ordinal: number;
  container: FindContainer | null;
}

const toolText = (part: Parameters<typeof toolEntryOf>[0]): string => {
  const e = toolEntryOf(part);
  return [e.name, e.summary, e.command ?? "", e.result ?? ""].join("\n");
};

/** The text a delivery block shows (no preamble, no marker), or undefined for text that is not drawn as one. Same order as the transcript. */
const deliveryBody = (role: string, text: string): string | undefined => {
  if (role !== "user") return undefined;
  const handoff = parseHandoffNotice(text);
  if (handoff) return handoff.body;
  const outcome = parseToolOutcome(text);
  if (outcome) return [outcome.sentence, outcome.service ?? ""].join("\n");
  return (parseWolfMessage(text) ?? parseWolfDeclined(text) ?? parseSubagentMessage(text) ?? parseThreadMessage(text))?.body;
};

/**
 * The matches in the loaded messages, in reading order. Reasoning and tool text count even while their block is collapsed,
 * because the match carries what to open; the keys are the ones the page keeps its open state under.
 * Only loaded messages are searched: earlier pages that are not loaded are not.
 * `standalone` is the page's set of settled-ask call ids: it splits tool runs, so the group keys match the rendered ones.
 */
export function findInMessages(messages: readonly ViewMessage[], q: string, standalone?: ReadonlySet<string>): FindMatch[] {
  if (q === "") return [];
  const out: FindMatch[] = [];
  for (const m of messages) {
    let ordinal = 0;
    const add = (text: string, container: FindContainer | null) => {
      for (let i = 0; i < findTextMatches(text, q).length; i++) out.push({ messageId: m.id, ordinal: ordinal++, container });
    };
    for (const item of renderItems(m.parts, m.id.startsWith("live-"), standalone)) {
      if (item.kind === "text") {
        // The "Handed off" card is always open and shows its own words, not the notice's: nothing to open.
        const card = m.role === "user" ? parseHandoffNotice(item.part.text ?? "")?.handoff : undefined;
        if (card) {
          add(Object.values(handoffCardText(card)).join("\n"), null);
          continue;
        }
        const body = deliveryBody(m.role, item.part.text ?? "");
        if (body === undefined) add(item.part.text ?? "", null);
        else add(body, { kind: "delivery", key: `${m.id}:d${item.index}` });
      } else if (item.kind === "reasoning") add(item.part.text ?? "", { kind: "reasoning", key: `${m.id}:r${item.index}` });
      else if (item.kind === "tool") add(toolText(item.part), { kind: "tool", keys: [`${m.id}:${item.key}`] });
      else if (item.kind === "group") for (const t of item.items) add(toolText(t.part), { kind: "tool", keys: [`${m.id}:${item.key}`, `${m.id}:${t.key}`] });
    }
  }
  return out;
}
