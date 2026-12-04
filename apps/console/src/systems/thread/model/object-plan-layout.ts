// Layout of a plan-graph object card: nodes in dependency levels. Pure.
import type { GraphData, GraphNode } from "@wolfpack/protocol/objects";

/** Nodes grouped by depth: level 0 depends on nothing; a node sits one level below its deepest dependency (`from` depends on `to`). */
export function planLevels(g: Pick<GraphData, "nodes" | "edges">): GraphNode[][] {
	const deps = new Map<string, string[]>();
	for (const e of g.edges) deps.set(e.from, [...(deps.get(e.from) ?? []), e.to]);
	const depth = new Map<string, number>();
	const visit = (id: string, seen: ReadonlySet<string>): number => {
		const known = depth.get(id);
		if (known !== undefined) return known;
		if (seen.has(id)) return 0; // a cycle never reaches here for a valid graph; stay safe
		const d = Math.max(-1, ...(deps.get(id) ?? []).map((t) => visit(t, new Set(seen).add(id)))) + 1;
		depth.set(id, d);
		return d;
	};
	const levels: GraphNode[][] = [];
	for (const n of g.nodes) (levels[visit(n.id, new Set())] ??= []).push(n);
	return levels.map((l) => l ?? []);
}
