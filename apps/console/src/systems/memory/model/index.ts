// Types and pure state of the Memory system: what the pool bar and the Den row read from a wolf's status and tree.
import { poolSummary } from "../../../shared/memory-models";
import type { MemoryPoolStatus, MemoryTree } from "../../../shared/memory-models";

export const SECTIONS = ["observations", "topics"] as const;
export type Section = (typeof SECTIONS)[number];

/** `?section=`: an unknown or missing one is Observations. */
export function sectionOf(raw: string | null): Section {
	return raw === "topics" ? "topics" : "observations";
}

/** The pool line and bar. BUG-09 (a wolf with a stale status showed a bare "–" and no bar): no pool now says so in words; the bar is drawn only with a reading. */
export function poolReading(pool: MemoryPoolStatus | null): { text: string; fill: number | null } {
	const s = poolSummary(pool);
	return s ? { text: s.tokensText, fill: s.fill } : { text: "No pool reading yet", fill: null };
}

/** BUG-07 (a wrong Den count on the stable channel): the Den is the tree's untagged pending, not a total taken from the pool, which also holds tagged work. */
export function denCount(tree: MemoryTree | null, _pool: { count: number }): number | null {
	return tree ? tree.den.pending : null;
}
