// KB replayer (pure): the last 24h of KB changes grouped into batches, opacity by age, and a batch's paths as graph node ids.
import type { KbActivityChange } from "@wolfpack/protocol";

export const WINDOW_MS = 24 * 3_600_000;
/** Opacity of a batch exactly 24h old. */
export const MIN_OPACITY = 0.15;

export type Change = Pick<KbActivityChange, "at" | "entryId" | "action" | "title" | "domain" | "path" | "runId" | "from" | "denTopicId">;

export interface Batch {
	/** runId, or `solo:<entryId>@<at>` for a change with no runId. */
	id: string;
	/** Newest change time (ms). */
	at: number;
	kind: string;
	counts: Record<string, number>;
	domains: string[];
	changes: Change[];
}

/** Batch kind from the change origin: `from` names the source (sweep wolves, graduation, ...); retire/other actions fall back to the action. */
export function batchKind(changes: readonly Change[]): string {
	const first = changes[0]!;
	if (changes.every((c) => c.action === "retire")) return "retire";
	const f = (first.from ?? "").toLowerCase();
	if (f.includes("graduat")) return "graduation";
	if (f.includes("promote")) return "promote";
	if (f.includes("split")) return "split";
	if (f.includes("history")) return "history";
	return changes.length === 1 && !first.runId ? first.action : "sweep";
}

/** Groups changes within [now-24h, now] by runId (no runId: its own batch), newest batch first. Changes inside a batch are newest first. */
export function groupBatches(changes: readonly Change[], now: number): Batch[] {
	const map = new Map<string, Change[]>();
	for (const c of changes) {
		const t = Date.parse(c.at);
		if (!Number.isFinite(t) || t > now || now - t > WINDOW_MS) continue;
		const id = c.runId ?? `solo:${c.entryId}@${c.at}`;
		let list = map.get(id);
		if (!list) map.set(id, (list = []));
		list.push(c);
	}
	const out: Batch[] = [];
	for (const [id, list] of map) {
		list.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
		const counts: Record<string, number> = {};
		for (const c of list) counts[c.action] = (counts[c.action] ?? 0) + 1;
		const domains = [...new Set(list.flatMap((c) => (c.domain ? [c.domain] : [])))].sort();
		out.push({ id, at: Date.parse(list[0]!.at), kind: batchKind(list), counts, domains, changes: list });
	}
	return out.sort((a, b) => b.at - a.at);
}

/** 1 at age 0, falling linearly to MIN_OPACITY at 24h. */
export function opacityByAge(ageMs: number): number {
	const a = Math.min(Math.max(ageMs, 0), WINDOW_MS) / WINDOW_MS;
	return 1 - a * (1 - MIN_OPACITY);
}

/** Graph node ids a change lights: its domain, each section on its path and the entry. Path ids: first is the domain, the rest section ids. */
export function nodeIdsOf(c: Pick<Change, "entryId" | "domain" | "path">): string[] {
	const ids: string[] = [];
	const path = c.path ?? [];
	const dom = c.domain ?? path[0]?.id;
	if (dom) ids.push(`dom:${dom}`);
	for (const p of path.slice(1)) ids.push(`sec:${p.id}`);
	ids.push(`ent:${c.entryId}`);
	return ids;
}

export interface HighlightSetOut { ids: Set<string>; opacity: number }

/** One set per batch at or before `playhead` (ms): opacity by the batch's age at the playhead; batches older than 24h before it are dropped. */
export function setsAt(batches: readonly Batch[], playhead: number): HighlightSetOut[] {
	const out: HighlightSetOut[] = [];
	for (const b of batches) {
		const age = playhead - b.at;
		if (age < 0 || age > WINDOW_MS) continue;
		out.push({ ids: new Set(b.changes.flatMap(nodeIdsOf)), opacity: opacityByAge(age) });
	}
	return out;
}

/** A single batch at full opacity (hover / selection). */
export function setOfBatch(b: Batch): HighlightSetOut[] {
	return [{ ids: new Set(b.changes.flatMap(nodeIdsOf)), opacity: 1 }];
}
