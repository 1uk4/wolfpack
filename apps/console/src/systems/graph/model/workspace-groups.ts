/**
 * Workspace groups (work-wolfpack-Bl5y0M6): the pack graph's `in` edges into a `ws:` node, read as a bubble around that workspace's
 * work items, threads and KB entries. Pure. These are derived from the hub snapshot every time and never stored: the user-defined
 * graph groups (model/groups.ts, /api/graph/groups) stay separate. `canvasWorkspaceGroups` maps them onto the KB canvas's group shape,
 * so the existing group pull and bubble drawing handle layout and rendering.
 */
import type { PackGraph } from "@wolfpack/protocol";

export interface WorkspaceGroup {
	/** The ws: node id, e.g. "ws:acme". */
	id: string;
	label: string;
	/** "git" when the pack graph's workspace node carries counts.git, else "folder". */
	kind: "git" | "folder";
	members: { work: string[]; threads: string[]; kb: string[] };
}

export function workspaceGroups(graph: Pick<PackGraph, "nodes" | "edges">): WorkspaceGroup[] {
	const byId = new Map(graph.nodes.map((n) => [n.id, n] as const));
	const out = new Map<string, WorkspaceGroup>();
	for (const n of graph.nodes) if (n.kind === "workspace") out.set(n.id, { id: n.id, label: n.label, kind: n.counts?.git ? "git" : "folder", members: { work: [], threads: [], kb: [] } });
	for (const e of graph.edges) {
		if (e.kind !== "in") continue;
		const g = out.get(e.to);
		const from = byId.get(e.from);
		if (!g || !from) continue;
		if (from.kind === "work-item") g.members.work.push(from.id);
		else if (from.kind === "thread") g.members.threads.push(from.id);
		else if (from.kind === "kb-entry") g.members.kb.push(from.id);
	}
	return [...out.values()].filter((g) => g.members.work.length + g.members.threads.length + g.members.kb.length > 0).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** The shape of the canvas's CanvasGroup (views/canvas/map-types.ts). */
export interface WorkspaceCanvasGroup {
	id: string;
	label: string;
	color: string;
	icon: string | null;
	members: string[];
	parts: string[][];
}

/** Resolve workspace groups against the nodes the canvas draws: members the canvas does not have are dropped, and KB nodes whose domain is the workspace join it. */
export function canvasWorkspaceGroups(
	groups: readonly WorkspaceGroup[],
	nodes: ReadonlyArray<{ id: string; domain?: string | null }>,
	color: string,
): WorkspaceCanvasGroup[] {
	const drawn = new Set(nodes.map((n) => n.id));
	const out: WorkspaceCanvasGroup[] = [];
	for (const g of groups) {
		const domain = g.id.replace(/^ws:/, "");
		const ids = new Set<string>();
		for (const id of [...g.members.work, ...g.members.threads, ...g.members.kb]) if (drawn.has(id)) ids.add(id);
		for (const n of nodes) if (n.domain === domain) ids.add(n.id);
		if (ids.size === 0) continue;
		const part = [...ids];
		out.push({ id: g.id, label: g.label, color, icon: g.kind === "git" ? "git-branch" : "folder", members: part, parts: [part] });
	}
	return out;
}

/** The nodes that carry a workspace's centre glyph: the `dom:<workspace>` node of each group, when the canvas draws it. */
export function centreIcons(groups: readonly WorkspaceGroup[], nodeIds: readonly string[]): { node: string; icon: "git-branch" | "folder"; group: string }[] {
	const have = new Set(nodeIds);
	const out: { node: string; icon: "git-branch" | "folder"; group: string }[] = [];
	for (const g of groups) {
		const node = `dom:${g.id.replace(/^ws:/, "")}`;
		if (have.has(node)) out.push({ node, icon: g.kind === "git" ? "git-branch" : "folder", group: g.id });
	}
	return out;
}
