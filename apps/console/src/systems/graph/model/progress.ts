/**
 * Feature progress (the green ring on a feature's work node): of a work item's child items, how many are completed
 * (stage shipped, live or graduated). Archived children count in neither number; no counted children means no entry (no ring).
 * Rows are the hub's work list (`GET /v1/work`): the graph payload only draws open items, so the done children come from the list.
 */
export interface ProgressRow {
	id: string;
	stage: string;
	partOf?: string | null;
	archived?: boolean;
}
export interface FeatureProgress {
	done: number;
	total: number;
}

const COMPLETE_STAGES: ReadonlySet<string> = new Set(["shipped", "live", "graduated"]);

/** The 0-1 share for a ring, or undefined when there is nothing to show. */
export function progressShare(p: FeatureProgress | null | undefined): number | undefined {
	return p && p.total > 0 ? Math.min(1, Math.max(0, p.done / p.total)) : undefined;
}

/** Work id to its progress. */
export function featureProgress(rows: readonly ProgressRow[]): Map<string, FeatureProgress> {
	const out = new Map<string, FeatureProgress>();
	for (const r of rows) {
		if (!r.partOf || r.partOf === r.id || r.archived) continue;
		const p = out.get(r.partOf) ?? { done: 0, total: 0 };
		p.total++;
		if (COMPLETE_STAGES.has(r.stage)) p.done++;
		out.set(r.partOf, p);
	}
	return out;
}
