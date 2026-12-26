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

export function findTrigger(text: string, caret: number, rule: TriggerRule): ActiveTrigger | null {
  const before = text.slice(0, caret);
  const start = before.search(/\S*$/);
  if (before[start] !== rule.char || (rule.at === "start" && start !== 0)) return null;
  const rest = text.slice(caret).search(/\s/);
  return { char: rule.char, query: before.slice(start + 1), start, end: rest < 0 ? text.length : caret + rest };
}

export interface TriggerItem {
  id: string;
  /** The name: what the query matches and what a pick writes after the trigger character. */
  label: string;
  description?: string;
}

/** Names starting with the query, then names containing it; each group keeps the given order. */
export function filterItems<T extends TriggerItem>(items: readonly T[], query: string): T[] {
  const q = query.toLowerCase();
  const rank = (i: T) => i.label.toLowerCase().indexOf(q);
  return [...items.filter((i) => rank(i) === 0), ...items.filter((i) => rank(i) > 0)];
}

/** The DOM id of a listed option, shared by the menu (which renders it) and the field (which points at it). */
export const optionId = (listId: string, index: number): string => `${listId}-${index}`;
