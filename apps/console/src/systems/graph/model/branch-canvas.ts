/**
 * Branch trees on the canvas (work-wolfpack-WFCDu7S): the rows of each git workspace's branch tree, turned into canvas nodes and edges by
 * branch-tree.ts, are added to the canvas data after toCanvasData. No second layout: the nodes form the workspace's group (the outline round the tree; work, thread and KB nodes are never members), the child-of edges are ordinary hierarchy links, and a branch with a work item is linked to that node.
 */
import type { WorkspaceBranch } from "@wolfpack/protocol";
import { branchClickTarget, branchTreeNodes, type BranchNode, type BranchStatus } from "./branch-tree";
import { tokenHex } from "../views/token-hex";
import type { KbCanvasData, KbCanvasGlyph, NodeStyle } from "./kb-graph-model";
import type { WorkspaceGroup } from "./workspace-groups";

/** Theme tokens, read at draw time (tokenHex) so the tree follows the light/dark theme. */
export const BRANCH_STATUS_TOKEN: Record<BranchStatus, string> = {
	merged: "--muted-foreground",
	ahead: "--status-online",
	behind: "--status-attention",
	"ahead+behind": "--status-error",
	even: "--primary",
};

/** Open branches read at normal zoom; the home branch is the tree's trunk, so it is larger and labelled earlier. Merged ones stay small and dim. */
const BRANCH_STYLE: NodeStyle = { radius: 1.3, shape: "disc", ring: 0, dim: false, labelGate: 0.9, blocked: false };
const HOME_STYLE: NodeStyle = { radius: 2.6, shape: "disc", ring: 0, dim: false, labelGate: 0.5, blocked: false };
const MERGED_STYLE = { radius: 0.7, shape: "ring" as const, ring: 0.3, dim: true, labelGate: 1.6 };
/** The rows carry no date, so "most recent" is the order the hub returns them in. */
const MERGED_CAP = 8;
const BRANCH_DEPTH = 3;
/** The KB graph names a work node `work:<id>`; a branch row carries the full id `work-<domain>-<id>`. */
const mapNode = (id: string): string => (id.startsWith("work:work-") ? `work:${workSuffix(id)}` : id);

/** The 7-character id at the end of a full work id (`work-<domain>-<id>`); the domain may hold `-` or `_`. Anything else comes back unchanged. */
export const workSuffix = (id: string): string => /-([A-Za-z0-9]{7})$/.exec(id)?.[1] ?? id;

/** `trees` maps a workspace node id ("ws:acme") to its branch rows; null (a folder workspace, no wolf online) draws nothing. */
export function withBranchTrees(canvas: KbCanvasData, trees: Readonly<Record<string, readonly WorkspaceBranch[] | null | undefined>>, workspaces: readonly WorkspaceGroup[] = []): KbCanvasData {
	const ids = new Set(canvas.nodes.map((n) => n.id));
	const nodes = [...canvas.nodes];
	const edges = [...canvas.edges];
	const depths = new Map(canvas.depths);
	const groups = canvas.groups.map((g) => ({ ...g }));
	const glyphs: KbCanvasGlyph[] = [];
	const info = new Map(workspaces.map((w) => [w.id, w] as const));
	for (const [ws, listed] of Object.entries(trees)) {
		if (!listed || listed.length === 0) continue;
		// A checkout on a detached HEAD lists no home row and every parent as "HEAD": add the trunk so the rest hang off it.
		const rows = listed.some((r) => r.kind === "home") ? listed : [{ name: ws.replace(/^ws:/, ""), kind: "home" as const, parent: null, path: null, ahead: 0, behind: 0, merged: false, tip: "" }, ...listed];
		const tree = branchTreeNodes(ws, rows, (id) => ids.has(mapNode(id)));
		// Only a git workspace is outlined, and only round its branch nodes (the trunk is one of them).
		const meta = info.get(ws);
		if (meta && meta.kind !== "git") continue;
		const colour = canvas.nodes.find((n) => n.id === `dom:${ws.replace(/^ws:/, "")}`)?.color ?? tokenHex("--muted-foreground");
		const group = { id: ws, label: meta?.label ?? ws.replace(/^ws:/, ""), color: colour, icon: "git-branch", members: [] as string[], parts: [[]] as string[][] };
		let mergedShown = 0;
		for (const n of tree.nodes) {
			if (ids.has(n.id)) continue;
			if (n.merged && n.branchKind !== "home" && ++mergedShown > MERGED_CAP) continue;
			ids.add(n.id);
			const merged = n.merged;
			nodes.push({ id: n.id, label: n.label, color: tokenHex(BRANCH_STATUS_TOKEN[n.status]), ...(n.branchKind === "home" ? HOME_STYLE : merged ? { ...BRANCH_STYLE, ...MERGED_STYLE } : BRANCH_STYLE) });
			depths.set(n.id, BRANCH_DEPTH);
			group.members.push(n.id);
			group.parts[0]!.push(n.id);
			if (n.branchKind === "home") glyphs.push({ node: n.id, icon: "git-branch", color: colour });
		}
		if (group.members.length > 0) groups.push(group);
		// The home branch's edge to the ws node has no endpoint on the canvas (the ws node is a group, not a node): the group holds it.
		for (const e of tree.edges) if (ids.has(e.from) && ids.has(mapNode(e.to))) edges.push({ from: e.from, to: mapNode(e.to) });
	}
	for (const w of workspaces) {
		const dom = `dom:${w.id.replace(/^ws:/, "")}`;
		if (w.kind === "folder" && ids.has(dom)) glyphs.push({ node: dom, icon: "folder", color: canvas.nodes.find((n) => n.id === dom)!.color });
	}
	return { ...canvas, nodes, edges, depths, groups, glyphs };
}

/** The `#/` href a click on a branch node opens: its live thread, else its work item; null for anything that is not a branch node or has neither. */
export function branchNodeTarget(id: string, trees: Readonly<Record<string, readonly WorkspaceBranch[] | null | undefined>>): ReturnType<typeof branchClickTarget> {
	if (!id.startsWith("br:")) return null;
	for (const [ws, rows] of Object.entries(trees)) {
		const prefix = `br:${ws}:`;
		if (!id.startsWith(prefix)) continue;
		const row = rows?.find((r) => r.name === id.slice(prefix.length));
		if (!row) continue;
		const n: Pick<BranchNode, "thread" | "workId"> = { thread: row.thread ?? null, workId: row.workId ?? null };
		return branchClickTarget(n);
	}
	return null;
}
