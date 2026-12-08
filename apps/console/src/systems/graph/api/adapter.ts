// SDK data to what the ported renderer reads (decision 0093). Pure functions, no I/O.
//   - The drawn map is the KB graph (`api.kb.graph`): its nodes carry kind, stage, archived, domain and the hierarchy/dependsOn edges the
//     renderer, the progress ring and the routes are built from. Feature progress comes from those nodes alone, so no /v1/work read is needed.
//   - The pack graph (`api.graph.get`) says who is there: wolves, the threads they run and the work item each thread is bound to. The live
//     overlay (step 4) reads that; this module turns its ids into ids of nodes that are actually on the map.
// Ids differ between the two payloads: the KB graph names a work node `work:<id>` and the pack graph `work:<work-domain-id>` (the full id);
// `entries` and `den` ids agree. Nothing here slices a prefix by length.
import type { PackGraph } from "@wolfpack/protocol";
import type { KbGraph } from "../model/kb-types";
import { workspaceGroups, type WorkspaceGroup } from "../model/workspace-groups";

export interface PackWolf {
	name: string;
	/** Machine node label the wolf is hosted on, when the payload says. */
	machine: string | null;
	workspaces: string[];
}

export interface PackThread {
	id: string;
	wolf: string;
	label: string;
	/** The map node of the work item the thread is bound to; null when it is not on the map. */
	workNode: string | null;
	/** The workspace (no `ws:` prefix) of the thread's `in` edge, else its node's `workspace`; null when unknown. */
	workspace: string | null;
}

export interface GraphData {
	kb: KbGraph;
	wolves: PackWolf[];
	threads: PackThread[];
	/** Workspace bubbles: members already named by map node id (a work member the map lacks is dropped). */
	workspaces: WorkspaceGroup[];
}

// A full work id is work-<domain>-<id>. The domain part matches [a-z0-9]+, so a hyphenated domain (work-my-domain-abc) would split wrongly:
// the domains in use today have no hyphen. TODO: take the domain list from the KB graph when one does.
const FULL_WORK = /^work-[a-z0-9]+-(.+)$/i;

/** The id of the map node a pack-graph node id stands for, or null when the map has no such node. `has` answers for the KB graph's node ids. */
export function mapNodeId(packNodeId: string, has: (nodeId: string) => boolean): string | null {
	if (has(packNodeId)) return packNodeId;
	if (packNodeId.startsWith("work:")) {
		const m = FULL_WORK.exec(packNodeId.slice("work:".length));
		if (m && has(`work:${m[1]}`)) return `work:${m[1]}`;
	}
	return null;
}

const after = (id: string, prefix: string): string | null => (id.startsWith(prefix) && id.length > prefix.length ? id.slice(prefix.length) : null);

export function packWolves(pack: PackGraph | null): PackWolf[] {
	if (!pack) return [];
	const label = new Map(pack.nodes.map((n) => [n.id, n.label] as const));
	const out: PackWolf[] = [];
	for (const n of pack.nodes) {
		const name = n.kind === "wolf" ? after(n.id, "wolf:") : null;
		if (!name) continue;
		const host = pack.edges.find((e) => e.kind === "hosts" && e.to === n.id && e.from.startsWith("mach:"));
		const workspaces = pack.edges.filter((e) => e.kind === "in" && e.from === n.id).map((e) => after(e.to, "ws:")).filter((w): w is string => w !== null);
		out.push({ name, machine: host ? (label.get(host.from) ?? null) : null, workspaces });
	}
	return out;
}

export function packThreads(pack: PackGraph | null, has: (nodeId: string) => boolean): PackThread[] {
	if (!pack) return [];
	const out: PackThread[] = [];
	for (const n of pack.nodes) {
		const id = n.kind === "thread" ? after(n.id, "thr:") : null;
		if (!id) continue;
		const runner = pack.edges.find((e) => e.kind === "runs" && e.to === n.id);
		const wolf = runner ? after(runner.from, "wolf:") : null;
		if (!wolf) continue;
		const bound = pack.edges.find((e) => e.kind === "bound-to" && e.from === n.id);
		const inWs = pack.edges.find((e) => e.kind === "in" && e.from === n.id && e.to.startsWith("ws:"));
		out.push({ id, wolf, label: n.label, workNode: bound ? mapNodeId(bound.to, has) : null, workspace: (inWs ? after(inWs.to, "ws:") : null) ?? (n.workspace ?? null) });
	}
	return out;
}

export function adaptGraph(kb: KbGraph, pack: PackGraph | null): GraphData {
	const ids = new Set(kb.nodes.map((n) => n.id));
	const has = (id: string) => ids.has(id);
	const workspaces = (pack ? workspaceGroups(pack) : []).map((g) => ({
		...g,
		members: { ...g.members, work: g.members.work.map((w) => mapNodeId(w, has)).filter((w): w is string => w !== null) },
	}));
	return { kb, wolves: packWolves(pack), threads: packThreads(pack, has), workspaces };
}
