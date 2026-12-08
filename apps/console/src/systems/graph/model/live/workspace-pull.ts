/**
 * BRANCH PULL (pure): a branch subtree drifts toward the feature thread working on that branch, and the Workspace node floats between its
 * subtrees like the home wolf floats between its feature wolves (balancePoint, live-wolf-float.ts). Live visual offsets only, never saved.
 * Matching works on the old hub's presence (no `workspace`, no focus events): thread field, then work id in the branch name, then subagents.
 * work-wolfpack-YP16nuz (replaces the whole-workspace lean of work-wolfpack-a2jRuOS).
 */
import { balancePoint, type Pt } from "./live-wolf-float";
import type { LiveTuning } from "./live-tuning";

/** A branch node of a workspace tree: its node id, branch name, parent node (a branch node or the Workspace node) and live thread. */
export interface WsBranchRef { node: string; branch: string; parent: string | null; thread: string | null; merged?: boolean }
export interface WsTreeRef { id: string; members: readonly string[]; branches?: readonly WsBranchRef[] }
/** A thread or subagent that works now. `workItem` is the full work id when known; `ws` the workspace name when an event said so. */
export interface WorkingThread { key: string; id: string; workItem?: string; subagent?: string; parentThreadId?: string; ws?: string; pos: Pt }
export interface BranchMatch { key: string; node: string; ws: string; pos: Pt }

const shortOf = (id: string, workItem?: string): string | null => /-([A-Za-z0-9]+)$/.exec(workItem ?? "")?.[1] ?? /feature-work-[^-/]+-([A-Za-z0-9]+)$/.exec(id)?.[1] ?? null;

type Row = { branch: string; thread: string | null; merged?: boolean };

/** Thread-field rows first, then unmerged over merged; the first of equals keeps the row order. */
function best(rows: readonly Row[], thread: string | null): string | null {
	let top: Row | null = null;
	let topScore = -1;
	for (const r of rows) {
		const score = (thread && r.thread === thread ? 2 : 0) + (r.merged ? 0 : 1);
		if (score > topScore) { top = r; topScore = score; }
	}
	return top?.branch ?? null;
}

function baseBranch(rows: readonly Row[], id: string, workItem?: string): string | null {
	const byThread = rows.filter((r) => r.thread === id);
	if (byThread.length > 0) return best(byThread, id);
	const s = shortOf(id, workItem);
	if (!s) return null;
	const feat = `feat/${s}`;
	const fix = `fix/${s}`;
	// Exact name or `<prefix>-…`: the id never matches inside a longer id.
	return best(rows.filter((r) => r.branch === feat || r.branch === fix || r.branch.startsWith(`${feat}-`) || r.branch.startsWith(`${fix}-`)), null);
}

/** A subagent's own branch `<base>--<name>-<hash>`, found without a parent thread: the base must carry the work id, or be the only such branch. */
function ownSubBranch(rows: readonly Row[], name: string, workItem?: string): string | null {
	const s = /-([A-Za-z0-9]+)$/.exec(workItem ?? "")?.[1] ?? null;
	const marker = `--${name}-`;
	const hits = rows.filter((r) => {
		const i = r.branch.indexOf(marker);
		return i > 0 && /^[A-Za-z0-9]+$/.test(r.branch.slice(i + marker.length));
	});
	const mine = s ? hits.filter((r) => r.branch.startsWith(`feat/${s}-`) || r.branch.startsWith(`fix/${s}-`)) : hits;
	return mine.length === 1 || (s && mine.length > 1) ? best(mine, null) : null;
}

/** The branch a working thread is on: its `thread` row, else its work id in `feat|fix/<id>-…`; a subagent: `<parent branch>--<name>-<hash>`, else its own such branch, else the parent's branch. */
export function matchBranch(t: Pick<WorkingThread, "id" | "workItem" | "subagent" | "parentThreadId">, rows: readonly Row[]): string | null {
	if (!t.subagent) return baseBranch(rows, t.id, t.workItem);
	const parent = t.parentThreadId ? baseBranch(rows, t.parentThreadId, t.workItem) : null;
	if (parent) return rows.find((r) => r.branch.startsWith(`${parent}--${t.subagent}-`))?.branch ?? parent;
	return ownSubBranch(rows, t.subagent, t.workItem);
}

/** Each working thread's branch node. A thread naming its workspace is matched there only; otherwise every tree is tried (first hit wins). */
export function matchWorking(trees: readonly WsTreeRef[], working: readonly WorkingThread[]): BranchMatch[] {
	const out: BranchMatch[] = [];
	for (const w of working) {
		for (const tr of trees) {
			const name = tr.id.replace(/^ws:/, "");
			if (w.ws && w.ws !== name) continue;
			const rows = tr.branches ?? [];
			const b = matchBranch(w, rows);
			const node = b ? rows.find((r) => r.branch === b)?.node : undefined;
			if (node) { out.push({ key: w.key, node, ws: name, pos: w.pos }); break; }
		}
	}
	return out;
}

/** The offset goal of each matched branch node: `wsPull` of the way to its working threads' centroid. */
export function branchGoals(matches: readonly BranchMatch[], rest: (node: string) => Pt | null, t: Pick<LiveTuning, "wsPull">, reduced: boolean): Map<string, Pt> {
	const out = new Map<string, Pt>();
	if (reduced) return out;
	const by = new Map<string, Pt[]>();
	for (const m of matches) {
		const l = by.get(m.node);
		if (l) l.push(m.pos);
		else by.set(m.node, [m.pos]);
	}
	for (const [node, ps] of by) {
		const r = rest(node);
		if (!r) continue;
		const cx = ps.reduce((s, p) => s + p.x, 0) / ps.length;
		const cy = ps.reduce((s, p) => s + p.y, 0) / ps.length;
		out.set(node, { x: (cx - r.x) * t.wsPull, y: (cy - r.y) * t.wsPull });
	}
	return out;
}

/**
 * How far each node of a tree is drawn from rest: a branch node moves with every pulled ancestor-or-self (its subtree rides along), and the
 * Workspace node `facs:<name>` sits at the balance point of itself and its direct subtrees (each one weighs the same, like a feature wolf).
 */
const parents = new WeakMap<WsTreeRef, Map<string, string | null>>();

export function treeDisplacements(tree: WsTreeRef, off: ReadonlyMap<string, Pt>, rest: (node: string) => Pt | null): Map<string, Pt> {
	const out = new Map<string, Pt>();
	const branches = tree.branches ?? [];
	let parentOf = parents.get(tree);
	if (!parentOf) { parentOf = new Map(branches.map((b) => [b.node, b.parent] as const)); parents.set(tree, parentOf); }
	for (const b of branches) {
		let x = 0;
		let y = 0;
		for (let n: string | null | undefined = b.node, i = 0; n && i < 64; n = parentOf.get(n), i++) { const o = off.get(n); if (o) { x += o.x; y += o.y; } }
		if (x !== 0 || y !== 0) out.set(b.node, { x, y });
	}
	const wsNode = tree.members.find((m) => m.startsWith("facs:"));
	const wr = wsNode ? rest(wsNode) : null;
	if (wsNode && wr) {
		const kids = branches.filter((b) => b.parent === wsNode);
		const pulls = [{ x: wr.x, y: wr.y, w: 1 }];
		let any = false;
		for (const k of kids) {
			const r = rest(k.node);
			if (!r) continue;
			const d = out.get(k.node);
			if (d) any = true;
			pulls.push({ x: r.x + (d?.x ?? 0), y: r.y + (d?.y ?? 0), w: 1 });
		}
		if (any) { const p = balancePoint(pulls, wr); out.set(wsNode, { x: p.x - wr.x, y: p.y - wr.y }); }
	}
	return out;
}

/** One frame of the ease: an exponential approach with time constant `wsEaseSec` (dt clamped like the other springs). */
export function easeOffset(cur: Pt, goal: Pt, dtSec: number, t: Pick<LiveTuning, "wsEaseSec">): Pt {
	const dt = Math.min(Math.max(dtSec, 0), 0.05);
	const a = 1 - Math.exp(-dt / Math.max(t.wsEaseSec, 0.05));
	return { x: cur.x + (goal.x - cur.x) * a, y: cur.y + (goal.y - cur.y) * a };
}
