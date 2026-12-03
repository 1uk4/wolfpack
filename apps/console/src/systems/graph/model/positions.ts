import type { Pt } from "./float.ts";

/** Ids whose positions are remembered (pref `console.graph-positions`): graph node ids, plus floating wolves (`home:<wolf>`, `feature:<workId>`). */
const STORABLE_ID = /^(dom|ent|work|den|thr|ws|mach|home|feature):.+/;
const MAX_ID_LENGTH = 200;
export const MAX_SAVED_POSITIONS = 500;

export type PositionMap = Record<string, Pt>;

/** Keeps only well-formed entries: a storable id and finite coordinates. Nothing can alias a prototype key. */
export function sanitizePositions(raw: unknown): PositionMap {
	const out: PositionMap = Object.create(null) as PositionMap;
	if (!raw || typeof raw !== "object") return { ...out };
	let n = 0;
	for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
		if (n >= MAX_SAVED_POSITIONS) break;
		if (id.length > MAX_ID_LENGTH || !STORABLE_ID.test(id)) continue;
		const p = v as { x?: unknown; y?: unknown } | null;
		if (!p || typeof p.x !== "number" || typeof p.y !== "number" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
		out[id] = { x: p.x, y: p.y };
		n++;
	}
	return { ...out };
}
