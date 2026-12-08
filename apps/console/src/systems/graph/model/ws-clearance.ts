/**
 * Workspace outline clearance (work-wolfpack-Bl5y0M6): a workspace is drawn as an outline round its branch tree, and that outline must
 * stay out of its domain's KB region while the layout runs (the KB cluster grows over a tree seeded beside it). Pure: shifts the tree's
 * own nodes (and their anchors) and nothing else; positions are never saved by this pass.
 */
import type { Position } from "./geometry.ts";

export interface ClearNode { id: string; x?: number; y?: number; fx?: number | null; fy?: number | null }
type Members = ReadonlyArray<{ id?: string; members: ReadonlyArray<string> }>;
type Edges = ReadonlyArray<{ from: string; to: string }>;

/** Outline pad round a tree (group-regions GROUP_PAD), label room above the rim, and a gap kept between outline and KB. */
export const OUTLINE_PAD = 90;
export const LABEL_ROOM = 24;
export const KB_MARGIN = 30;
/** Work nodes: the farthest tenth from dom: are outliers and are not obstacles. KB nodes (dom/sec/ent) are all obstacles. */
const WORK_KEEP = 0.9;
/** The rim label is treated as a circle of this radius centred 12 above the rim top (about half a label width). */
const LABEL_RADIUS = 60;
const NON_KB = /^(br|dom|ws|home|mach|wolf):/;

/** Every id of workspace `ws`'s domain: dom:<ws>, whatever reaches it over edges without crossing a branch/workspace/other domain node, its clusters, and ids carrying the workspace. */
export function domainIds(ws: string, ids: Iterable<string>, edges: Edges, clusters: Members | undefined): Set<string> {
	const domId = `dom:${ws}`;
	const reach = new Set<string>([domId]);
	for (const c of clusters ?? []) if (c.members.includes(domId)) for (const m of c.members) reach.add(m);
	const next = new Map<string, string[]>();
	for (const e of edges) {
		(next.get(e.from) ?? next.set(e.from, []).get(e.from)!).push(e.to);
		(next.get(e.to) ?? next.set(e.to, []).get(e.to)!).push(e.from);
	}
	const walk = [domId];
	for (const at of walk) {
		for (const m of next.get(at) ?? []) {
			if (reach.has(m) || NON_KB.test(m)) continue;
			reach.add(m);
			walk.push(m);
		}
	}
	const own = new RegExp(`^(work:work|ent:kb)-${ws.replace(/[^\w]/g, "\\$&")}-`);
	for (const m of ids) if (own.test(m)) reach.add(m);
	for (const m of [...reach]) if (m.startsWith("br:")) reach.delete(m);
	return reach;
}

/** The domain's actual nodes: every non-work one, plus the nearest 90% of its work: nodes by distance from dom:. */
function obstaclesOf(ws: string, dom: Position, nodes: ReadonlyMap<string, ClearNode>, edges: Edges, clusters: Members | undefined): Position[] {
	const kb: Position[] = [];
	const work: Array<{ p: Position; d: number }> = [];
	for (const id of domainIds(ws, nodes.keys(), edges, clusters)) {
		const n = nodes.get(id);
		if (!n || n.x === undefined || n.y === undefined) continue;
		const p = { x: n.x, y: n.y };
		if (id.startsWith("work:")) work.push({ p, d: Math.hypot(p.x - dom.x, p.y - dom.y) });
		else kb.push(p);
	}
	work.sort((a, b) => a.d - b.d);
	return [...kb, ...work.slice(0, Math.ceil(work.length * WORK_KEEP)).map((w) => w.p)];
}

/** Closed form: how far a circle (centre `c`, radius `rho`) must slide along unit `u` to leave every obstacle behind it; 0 when none is inside. */
function clearDistance(obstacles: ReadonlyArray<Position>, c: Position, u: Position, rho: number): number {
	let move = 0;
	for (const o of obstacles) {
		const wx = o.x - c.x;
		const wy = o.y - c.y;
		const along = wx * u.x + wy * u.y;
		const perp2 = wx * wx + wy * wy - along * along;
		if (perp2 >= rho * rho) continue;
		const end = along + Math.sqrt(rho * rho - perp2);
		if (end > 1e-6) move = Math.max(move, end);
	}
	return move;
}

interface Disc { x: number; y: number; r: number }

function discOf(points: ReadonlyArray<Position>, quantile: number, floor: number[] = []): Disc {
	const x = points.reduce((s, p) => s + p.x, 0) / points.length;
	const y = points.reduce((s, p) => s + p.y, 0) / points.length;
	const d = points.map((p) => Math.hypot(p.x - x, p.y - y)).sort((a, b) => a - b);
	return { x, y, r: Math.max(d[Math.max(0, Math.ceil(d.length * quantile) - 1)]!, ...floor) };
}

/**
 * Translate each workspace's tree (its group members) outward along the domain-centre to tree-centre ray until its outline (tree radius
 * + pad + label room) clears the domain region (p90 circle round the domain's nodes) by KB_MARGIN, then push trees of different
 * workspaces apart the same way. A tree already clear is not touched. `anchors`, when given, are shifted with their nodes.
 */
export function clearWorkspaceTrees(nodes: ReadonlyMap<string, ClearNode>, groups: Members | undefined, edges: Edges, clusters: Members | undefined, anchors?: Map<string, Position>): void {
	const ws = (groups ?? []).filter((g) => g.id?.startsWith("ws:"));
	if (ws.length === 0) return;
	const pos = (id: string): Position | null => {
		const n = nodes.get(id);
		return n && n.x !== undefined && n.y !== undefined ? { x: n.x, y: n.y } : null;
	};
	const shift = (ids: ReadonlyArray<string>, dx: number, dy: number) => {
		for (const id of ids) {
			const n = nodes.get(id);
			if (!n) continue;
			n.x = (n.x ?? 0) + dx;
			n.y = (n.y ?? 0) + dy;
			if (n.fx != null) n.fx += dx;
			if (n.fy != null) n.fy += dy;
			const a = anchors?.get(id);
			if (a) anchors!.set(id, { x: a.x + dx, y: a.y + dy });
		}
	};
	const tree = (g: Members[number]) => {
		const ids = g.members.filter((m) => nodes.has(m));
		const pts = ids.flatMap((m) => pos(m) ?? []);
		if (pts.length === 0) return null;
		const c = discOf(pts, 1);
		return { ids, c: { x: c.x, y: c.y, r: c.r + OUTLINE_PAD + LABEL_ROOM } as Disc };
	};
	const push = (ids: string[], from: Disc, c: Disc, need: number, fallback: Position) => {
		const d = Math.hypot(c.x - from.x, c.y - from.y);
		if (d >= need) return;
		const [ux, uy] = d > 1e-6 ? [(c.x - from.x) / d, (c.y - from.y) / d] : [fallback.x, fallback.y];
		shift(ids, ux * (need - d), uy * (need - d));
	};
	for (const g of ws) {
		const t = tree(g);
		const dom = pos(`dom:${g.id!.slice(3)}`);
		if (!t || !dom) continue;
		const obstacles = obstaclesOf(g.id!.slice(3), dom, nodes, edges, clusters);
		const len = Math.hypot(t.c.x - dom.x, t.c.y - dom.y);
		const u = len > 1e-6 ? { x: (t.c.x - dom.x) / len, y: (t.c.y - dom.y) / len } : { x: 1, y: 0 };
		const rim = t.c.r - LABEL_ROOM;
		// Two circles ride with the tree: the outline (+ label room + margin) and the label (a circle round the rim top).
		const s1 = clearDistance(obstacles, t.c, u, t.c.r + KB_MARGIN);
		const s2 = clearDistance(obstacles, { x: t.c.x, y: t.c.y - rim - 12 }, u, LABEL_RADIUS);
		const move = Math.max(s1, s2);
		if (move > 0) shift(t.ids, u.x * move, u.y * move);
	}
	for (let pass = 0; pass < 3; pass++) {
		for (let i = 0; i < ws.length; i++) {
			for (let j = i + 1; j < ws.length; j++) {
				const a = tree(ws[i]!);
				const b = tree(ws[j]!);
				if (!a || !b) continue;
				push(b.ids, a.c, b.c, a.c.r + b.c.r + KB_MARGIN, { x: 1, y: 0 });
			}
		}
	}
}
