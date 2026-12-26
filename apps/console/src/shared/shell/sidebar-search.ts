// Search ranking for the sessions list: a title that starts with the words beats one that has them at the start of a word, which beats
// one that has them somewhere inside. Written from the owner's described behaviour, not from the old source.
import type { AnyThreadSummary } from "@wolfpack/protocol";

/** Points one word earns in one field: whole field, start of field, start of a word, anywhere inside, scattered letters in order (below all of those), or nothing. */
function wordScore(field: string, word: string): number {
  if (field === word) return 4;
  if (field.startsWith(word)) return 3;
  if (field.split(/[\s\-_/·]+/).some((w) => w.startsWith(word))) return 2;
  if (field.includes(word)) return 1;
  return isSubsequence(word, field) ? 0.5 : 0;
}

/** True when the letters of `word` appear in `field` in order, with anything between them ("frl" in "fix the relay"). */
function isSubsequence(word: string, field: string): boolean {
  let at = 0;
  for (const ch of field) if (ch === word[at] && ++at === word.length) return true;
  return false;
}

/**
 * How well a thread answers the query, or null when some word matches nowhere. Every word must match one of the thread's fields
 * (title, the git branch it works on, agent, and "orchestrator" for a home thread; the old console also scored an alias, which no thread summary carries yet); the best field counts per word. A blank query scores 0 for everything.
 */
export function threadScore(t: Pick<AnyThreadSummary, "title" | "agent" | "kind" | "workspace">, query: string): number | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const fields = [t.title, t.workspace?.branch ?? "", t.agent ?? "", t.kind === "home" ? "orchestrator" : ""].map((f) => f.toLowerCase());
  let total = 0;
  for (const w of words) {
    const best = Math.max(...fields.map((f) => wordScore(f, w)));
    if (best === 0) return null;
    total += best;
  }
  return total;
}

/** The items that match, best first; items with equal scores keep their order. A blank query keeps the list as it is. */
export function rankBy<T>(items: readonly T[], query: string, score: (item: T, q: string) => number | null): T[] {
  if (query.trim() === "") return [...items];
  return items
    .map((item, i) => ({ item, i, s: score(item, query) }))
    .filter((r): r is { item: T; i: number; s: number } => r.s !== null)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((r) => r.item);
}
