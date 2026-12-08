/**
 * Workspaces on the graph (work-wolfpack-Bl5y0M6): the pack graph's `ws:` nodes, read as a label and a kind. A workspace is drawn only as an
 * outline round its branch tree (model/branch-canvas.ts builds the canvas group from the br: nodes); its work items, threads and KB entries
 * keep their domain colouring and grouping. Derived from the hub snapshot every time and never stored.
 */
import type { PackGraph } from "@wolfpack/protocol";

export interface WorkspaceGroup {
	/** The ws: node id, e.g. "ws:acme". */
	id: string;
	label: string;
	/** "git" when the pack graph's workspace node carries counts.git, else "folder". */
	kind: "git" | "folder";
}

export function workspaceGroups(graph: Pick<PackGraph, "nodes">): WorkspaceGroup[] {
	return graph.nodes
		.filter((n) => n.kind === "workspace")
		.map((n): WorkspaceGroup => ({ id: n.id, label: n.label, kind: n.counts?.git ? "git" : "folder" }))
		.sort((a, b) => (a.id < b.id ? -1 : 1));
}
