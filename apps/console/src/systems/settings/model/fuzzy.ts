// A small fuzzy matcher for the font and model menus: the query's letters must appear in order. Tighter and earlier matches score higher.
function score(query: string, text: string): number | null {
	const q = query.toLowerCase();
	const t = text.toLowerCase();
	if (q === "") return 0;
	let at = -1;
	let total = 0;
	let prev = -2;
	for (const ch of q) {
		at = t.indexOf(ch, at + 1);
		if (at < 0) return null;
		total += at === prev + 1 ? 3 : 1;
		if (at === 0) total += 2;
		prev = at;
	}
	return total;
}

/** The items that match, best score first, then alphabetical by the text. An empty query keeps all, alphabetical. */
export function fuzzyRank<T>(query: string, items: readonly T[], text: (item: T) => string): T[] {
	return items
		.map((item) => ({ item, t: text(item), s: score(query.trim(), text(item)) }))
		.filter((x): x is { item: T; t: string; s: number } => x.s !== null)
		.sort((a, b) => b.s - a.s || a.t.localeCompare(b.t))
		.map((x) => x.item);
}
