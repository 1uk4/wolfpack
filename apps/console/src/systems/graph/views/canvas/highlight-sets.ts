/** Multi-set highlight: each set lights its nodes (and the edges between two of its nodes) at its own opacity. */
export interface HighlightSet {
	ids: ReadonlySet<string>;
	opacity: number;
}

/** Per-node opacity: the max over every set containing the node. Built once per setHighlightSets call. */
export function nodeOpacities(sets: ReadonlyArray<HighlightSet>): Map<string, number> {
	const out = new Map<string, number>();
	for (const s of sets) {
		for (const id of s.ids) {
			const cur = out.get(id);
			if (cur === undefined || s.opacity > cur) out.set(id, s.opacity);
		}
	}
	return out;
}

/** Edge opacity: the max over sets holding BOTH ends, so a domain, section, entry path reads as a path; `dim` otherwise. */
export function edgeOpacity(sets: ReadonlyArray<HighlightSet>, from: string, to: string, dim: number): number {
	let best = dim;
	for (let i = 0; i < sets.length; i++) {
		const s = sets[i]!;
		if (s.opacity > best && s.ids.has(from) && s.ids.has(to)) best = s.opacity;
	}
	return best;
}
