import type { PackGraph, PackGraphNodeKind } from "@wolfpack/protocol";
import type { Pt } from "./float.ts";

/** Ring radius per node kind (world px): the hub in the middle, the structure round it, knowledge and work further out. */
const RING: Partial<Record<PackGraphNodeKind, number>> = {
	machine: 130, workspace: 200, "kb-domain": 290, "work-item": 380, "den-topic": 110, "memory-pipeline": 70,
};
/** KB entries sit round their domain. */
const ENTRY_RADIUS = 44;

/**
 * Where the fixed nodes (everything but wolves and threads) sit: deterministic, no physics. The nodes of a kind share a ring, ordered by
 * id so a refetch never reshuffles them; entries cluster round their domain; the hub is the origin. Saved positions override these.
 */
export function layoutFixed(graph: PackGraph): Map<string, Pt> {
	const at = new Map<string, Pt>([["hub", { x: 0, y: 0 }]]);
	const byKind = new Map<PackGraphNodeKind, string[]>();
	for (const n of graph.nodes) {
		if (n.kind === "wolf" || n.kind === "thread" || n.kind === "hub" || n.kind === "kb-entry") continue;
		const ids = byKind.get(n.kind) ?? [];
		ids.push(n.id);
		byKind.set(n.kind, ids);
	}
	for (const [kind, ids] of byKind) {
		ids.sort();
		const r = RING[kind] ?? 300;
		// Each kind starts at its own angle so rings do not line up.
		const phase = ((kind.length * 37) % 360) * (Math.PI / 180);
		ids.forEach((id, i) => at.set(id, { x: Math.cos(phase + (i / ids.length) * 2 * Math.PI) * r, y: Math.sin(phase + (i / ids.length) * 2 * Math.PI) * r }));
	}
	const perDomain = new Map<string, string[]>();
	for (const e of graph.edges) {
		if (e.kind !== "in" || !e.from.startsWith("ent:")) continue;
		const list = perDomain.get(e.to) ?? [];
		list.push(e.from);
		perDomain.set(e.to, list);
	}
	for (const [dom, ents] of perDomain) {
		const c = at.get(dom) ?? { x: 0, y: 0 };
		ents.sort();
		ents.forEach((id, i) => at.set(id, { x: c.x + Math.cos((i / ents.length) * 2 * Math.PI) * ENTRY_RADIUS, y: c.y + Math.sin((i / ents.length) * 2 * Math.PI) * ENTRY_RADIUS }));
	}
	return at;
}
