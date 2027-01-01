export interface TriggerRule {
  char: string;
  /** "start": only as the first character of the field. "word": at the start or after whitespace. */
  at: "start" | "word";
}

export interface ActiveTrigger {
  char: string;
  /** What stands between the trigger character and the caret. */
  query: string;
  /** The range a pick replaces: the trigger character up to the end of its word. */
  start: number;
  end: number;
}

/** Where the word running through `from` ends: at whitespace, or punctuation that closes it (a full stop only when nothing follows). */
export function wordEnd(text: string, from: number): number {
  const stop = text.slice(from).search(/[\s,;:!?()[\]{}"']|\.(?=\s|$)/);
  return stop < 0 ? text.length : from + stop;
}

export function findTrigger(text: string, caret: number, rule: TriggerRule): ActiveTrigger | null {
  const before = text.slice(0, caret);
  const start = before.search(/\S*$/);
  if (before[start] !== rule.char || (rule.at === "start" && start !== 0)) return null;
  // The query ends where the name does: punctuation before the caret, a trailing full stop included, means the word is finished.
  if (wordEnd(text, start + 1) < caret) return null;
  const end = wordEnd(text, caret);
  // A second trigger character makes it something else: a path such as /tmp/x.
  if (text.slice(start + 1, end).includes(rule.char)) return null;
  return { char: rule.char, query: before.slice(start + 1), start, end };
}

export interface TriggerItem {
  id: string;
  /** The name: what the query matches and what a pick writes after the trigger character. */
  label: string;
  /** The word a pick writes after the trigger character when it differs from the label; the query matches it too. */
  insert?: string;
  description?: string;
}

/** Items whose label or inserted word is the query, then those where one starts with it, then those where one contains it; each group keeps the given order. */
export function filterItems<T extends TriggerItem>(items: readonly T[], query: string): T[] {
  const q = query.toLowerCase();
  // 0 exact, 1 prefix, 2 contains, 3 no match. An empty query is every item's prefix, never its exact name.
  const rank = (i: T) => {
    const words = [i.label, i.insert ?? i.label].map((w) => w.toLowerCase());
    if (words.includes(q)) return 0;
    if (words.some((w) => w.startsWith(q))) return 1;
    return words.some((w) => w.includes(q)) ? 2 : 3;
  };
  return items.filter((i) => rank(i) < 3).sort((a, b) => rank(a) - rank(b));
}

/** The DOM id of a listed option, shared by the menu (which renders it) and the field (which points at it). */
export const optionId = (listId: string, index: number): string => `${listId}-${index}`;
