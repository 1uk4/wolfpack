// Subsequence matching for the settings pickers.

/** Score of `query` as an in-order subsequence of `text`, or null when it does not fit. Higher is better. */
function score(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  let at = 0;
  let total = 0;
  let prev = -2;
  for (const ch of q) {
    const hit = t.indexOf(ch, at);
    if (hit < 0) return null;
    total += 1;
    if (hit === prev + 1) total += 3;
    if (hit === 0) total += 5;
    prev = hit;
    at = hit + 1;
  }
  return total;
}

/** The items that match, best score first, ties alphabetical. An empty query keeps all, alphabetical. */
export function fuzzyRank<T>(query: string, items: readonly T[], text: (item: T) => string): T[] {
  const q = query.trim();
  return items
    .map((item) => ({ item, label: text(item), s: q === "" ? 0 : score(q, text(item)) }))
    .filter((r): r is typeof r & { s: number } => r.s !== null)
    .sort((a, b) => b.s - a.s || a.label.localeCompare(b.label))
    .map((r) => r.item);
}
