import { parseObjectData } from "@wolfpack/protocol/objects";
import type { ChecklistData, DecisionData, GraphData, ViewData } from "@wolfpack/protocol/objects";
import type { ViewMessage } from "./view-types";

export type PinData =
	| { type: "checklist"; data: ChecklistData }
	| { type: "decision"; data: DecisionData }
	| { type: "graph"; data: GraphData }
	| { type: "view"; data: ViewData };

export type Pin = PinData & { objectId: string; rev: number; pinRev: number };

/** Objects of these types show once, the newest; views show every one. */
const ONE_PER_TYPE = new Set(["checklist", "decision", "graph"]);

/**
 * The objects the pinned strip lists, from the objects in the transcript (PIN RULE, packages/protocol/src/objects.ts):
 * the highest rev of each objectId counts; an object the agent set `pinned: false` is out; of checklist, decision and graph only
 * the most recent shows, views all. `dismissed` maps an objectId to the pinRev the owner closed: it stays hidden until a higher pinRev.
 * An object whose data does not fit its type is skipped. Newest first.
 */
export function derivePins(messages: readonly ViewMessage[], dismissed: ReadonlyMap<string, number> = new Map()): Pin[] {
	type Seen = { objectId: string; objectType: string; rev: number; pinned?: boolean; pinRev: number; data: unknown; recency: number };
	const byId = new Map<string, Seen>();
	let order = 0;
	for (const m of messages) {
		for (const p of m.parts) {
			if (p.type !== "object" || typeof p.objectId !== "string" || typeof p.objectType !== "string") continue;
			order++;
			const rev = typeof p.rev === "number" ? p.rev : 1;
			const prev = byId.get(p.objectId);
			if (prev && prev.rev > rev) continue;
			byId.set(p.objectId, {
				objectId: p.objectId, objectType: p.objectType, rev, data: p.data,
				pinRev: typeof p.pinRev === "number" ? p.pinRev : 0,
				...(typeof p.pinned === "boolean" ? { pinned: p.pinned } : {}),
				recency: typeof p.recency === "number" ? p.recency : order,
			});
		}
	}
	const eligible = [...byId.values()].filter((o) => o.pinned !== false).sort((a, b) => b.recency - a.recency);
	const out: Pin[] = [];
	const taken = new Set<string>();
	for (const o of eligible) {
		if (ONE_PER_TYPE.has(o.objectType)) {
			if (taken.has(o.objectType)) continue;
			taken.add(o.objectType);
		}
		const data = parseObjectData(o.objectType, o.data);
		if (data === undefined) continue;
		const closedAt = dismissed.get(o.objectId);
		if (closedAt !== undefined && o.pinRev <= closedAt) continue;
		out.push({ objectId: o.objectId, rev: o.rev, pinRev: o.pinRev, type: o.objectType, data } as Pin);
	}
	return out;
}

export type ObjectBlock = Pin & { pinned?: boolean; recency: number };

/** Every object in the transcript at its highest rev, with its pin state and recency (oldest first); data that does not fit its type is skipped. The pin store reads these. */
export function objectBlocks(messages: readonly ViewMessage[]): ObjectBlock[] {
	const byId = new Map<string, ObjectBlock>();
	let order = 0;
	for (const m of messages) {
		for (const p of m.parts) {
			if (p.type !== "object" || typeof p.objectId !== "string" || typeof p.objectType !== "string") continue;
			order++;
			const rev = typeof p.rev === "number" ? p.rev : 1;
			const prev = byId.get(p.objectId);
			if (prev && prev.rev > rev) continue;
			const data = parseObjectData(p.objectType, p.data);
			if (data === undefined) continue;
			byId.set(p.objectId, { objectId: p.objectId, rev, pinRev: typeof p.pinRev === "number" ? p.pinRev : 0, type: p.objectType, data, ...(typeof p.pinned === "boolean" ? { pinned: p.pinned } : {}), recency: typeof p.recency === "number" ? p.recency : order } as ObjectBlock);
		}
	}
	return [...byId.values()].sort((a, b) => a.recency - b.recency);
}
