import { createGraphSimulation, type DepthAnchor, type SimOptions } from "./force-sim.ts";
import type { Position } from "./geometry.ts";
import { settleAroundHome } from "./home-repel.ts";
import { BOOTSTRAP_GRAVITY, CLUSTER_PULL_STRENGTH, GROUP_PULL_STRENGTH, HOME_CLEAR_RADIUS, INCREMENTAL_GRAVITY, RIM_SPACING, type LayoutEdge, type LayoutNode } from "./layout-constants.ts";
import { seededRandom } from "./seeded-random.ts";

type Members = ReadonlyArray<{ members: ReadonlyArray<string> }>;

export interface IncrementalLayoutOptions {
	/** How many simulation ticks to run (300 when omitted). */
	ticks?: number;
	/** Share of a stored node's drift away from its saved spot that survives each tick (0.85 by default); 1 or higher disables the pull-back. */
	anchorRetention?: number;
	gravityStrength?: number;
	/** Cluster partition for the active grouping (domains or sections). Leave out for no cluster attraction. */
	clusters?: Members;
	clusterPullStrength?: number;
	/** Visual domain groups, drawn together softly (see SimOptions.groupPull). */
	groups?: ReadonlyArray<{ id?: string; members: ReadonlyArray<string> }>;
	groupPullStrength?: number;
	/** Hierarchy-depth anchoring; `center` is the origin unless given. */
	depthAnchor?: DepthAnchor;
	/** Dependency springs within a Factory (see SimOptions.depSprings). */
	depSprings?: SimOptions["depSprings"];
	/** Rest length per link (see SimOptions.linkLengths). */
	linkLengths?: SimOptions["linkLengths"];
}

const ORIGIN = { x: 0, y: 0 };
const FULL_TURN = 2 * Math.PI;

const meanOf = (points: ReadonlyArray<Position>, pick: (p: Position) => number): number => points.reduce((sum, p) => sum + pick(p), 0) / points.length;

/** Radius of the ring that stray new nodes are dropped on, measured from the layout that is already stored. */
function rimRadiusOf(anchors: ReadonlyMap<string, Position>, neighbours: ReadonlyMap<string, string[]>, count: number): number {
	let sumX = 0;
	let sumY = 0;
	let lowX = Infinity;
	let highX = -Infinity;
	let lowY = Infinity;
	let highY = -Infinity;
	const linked: Position[] = [];
	for (const [id, p] of anchors) {
		sumX += p.x;
		sumY += p.y;
		lowX = Math.min(lowX, p.x);
		highX = Math.max(highX, p.x);
		lowY = Math.min(lowY, p.y);
		highY = Math.max(highY, p.y);
		if ((neighbours.get(id)?.length ?? 0) > 0) linked.push(p);
	}
	let radius: number;
	if (linked.length > 0) {
		const mx = sumX / anchors.size;
		const my = sumY / anchors.size;
		radius = 1.7 * meanOf(linked, (p) => Math.hypot(p.x - mx, p.y - my));
	} else {
		radius = 1.15 * (Math.max(highX - lowX, highY - lowY) / 2);
	}
	return Math.min(radius, RIM_SPACING * Math.sqrt(count) + 100) + 4;
}

/** Outline pad round a tree (group-regions GROUP_PAD), label room above the rim, and a gap kept between outline and KB. */
const OUTLINE_PAD = 90;
const LABEL_ROOM = 24;
const KB_MARGIN = 30;

/** Scatter of a seeded tree round its seed point: grows with the node count, so the outline radius (tree extent + pad) can be known up front. */
const treeSpread = (count: number): number => 60 + 6 * Math.sqrt(count);

/** Where a branch tree of a workspace group is seeded (centre, plus its scatter): beyond the domain's KB cluster along the ray from the origin through `dom:<ws>`, far enough that the outline plus its label clears every KB node. Null when the group or dom node is not placed. */
function treeSeed(id: string, options: IncrementalLayoutOptions, edges: ReadonlyArray<LayoutEdge>, anchors: ReadonlyMap<string, Position>): { center: Position; spread: number } | null {
	const groups = options.groups;
	const group = groups?.find((g) => g.members.includes(id));
	if (!group?.id?.startsWith("ws:")) return null;
	const domId = `dom:${group.id.slice(3)}`;
	const dom = anchors.get(domId);
	if (!dom) return null;
	// The domain's whole KB: every placed node reachable from dom:<ws> over edges without crossing a branch, workspace or other domain node
	// (clusters alone can hold just its direct children when sections are clustered apart), plus any cluster that holds dom:<ws>.
	const reach = new Set<string>([domId]);
	for (const c of options.clusters ?? []) if (c.members.includes(domId)) for (const m of c.members) reach.add(m);
	const next = new Map<string, string[]>();
	for (const e of edges) {
		(next.get(e.from) ?? next.set(e.from, []).get(e.from)!).push(e.to);
		(next.get(e.to) ?? next.set(e.to, []).get(e.to)!).push(e.from);
	}
	const walk = [domId];
	for (const at of walk) {
		for (const m of next.get(at) ?? []) {
			if (reach.has(m) || /^(br|dom|ws|home|mach|wolf):/.test(m)) continue;
			reach.add(m);
			walk.push(m);
		}
	}
	// Work items hang off no KB edge: their ids carry the domain (`work:work-<ws>-<id>`, `ent:kb-<ws>-<id>`).
	const own = new RegExp(`^(work:work|ent:kb)-${group.id.slice(3).replace(/[^\\w]/g, "\\$&")}-`);
	for (const m of anchors.keys()) if (own.test(m)) reach.add(m);
	let kbExtent = 0;
	for (const m of reach) {
		const p = m.startsWith("br:") ? undefined : anchors.get(m);
		if (p) kbExtent = Math.max(kbExtent, Math.hypot(p.x - dom.x, p.y - dom.y));
	}
	const spread = treeSpread(group.members.filter((m) => m.startsWith("br:")).length);
	const dist = kbExtent + (20 + spread + OUTLINE_PAD) + LABEL_ROOM + KB_MARGIN;
	const len = Math.hypot(dom.x, dom.y);
	const [ux, uy] = len > 1 ? [dom.x / len, dom.y / len] : [1, 0];
	return { center: { x: dom.x + ux * dist, y: dom.y + uy * dist }, spread };
}

/** Signed angular difference a - b, wrapped into (-π, π]. */
function shortestArc(a: number, b: number): number {
	const wrapped = (a - b) % FULL_TURN;
	if (wrapped > Math.PI) return wrapped - FULL_TURN;
	if (wrapped <= -Math.PI) return wrapped + FULL_TURN;
	return wrapped;
}

/**
 * Lay out `nodes` around the positions already stored for them. Stored nodes begin at their saved spot and are tugged back toward it
 * a little on every tick. Newcomers start beside their neighbours, otherwise on the rim, otherwise scattered about. The run lasts a
 * fixed tick count and ends by moving things off the home icon. Seeds derive from node ids, so the result is deterministic.
 */
export function incrementalLayout(nodes: ReadonlyArray<{ id: string }>, edges: ReadonlyArray<LayoutEdge>, previous: ReadonlyMap<string, Position>, options: IncrementalLayoutOptions = {}): Map<string, Position> {
	const { ticks = 300, anchorRetention: retention = 0.85 } = options;
	const anchors = new Map<string, Position>();
	nodes.forEach(({ id }) => {
		const saved = previous.get(id);
		if (saved !== undefined) anchors.set(id, { ...saved });
	});
	const hasCore = anchors.size > 0;

	const neighbours = new Map<string, string[]>();
	const link = (a: string, b: string) => {
		const list = neighbours.get(a);
		if (list) list.push(b);
		else neighbours.set(a, [b]);
	};
	for (const e of edges) {
		link(e.from, e.to);
		link(e.to, e.from);
	}
	const rim = hasCore ? rimRadiusOf(anchors, neighbours, nodes.length) : 0;

	const start = new Map<string, Position>();
	for (const n of nodes) {
		const saved = anchors.get(n.id);
		if (saved) {
			start.set(n.id, saved);
			continue;
		}
		const rand = seededRandom(n.id);
		const ownLinks = neighbours.get(n.id) ?? [];
		const placed = ownLinks.flatMap((id) => {
			const p = anchors.get(id);
			return p ? [p] : [];
		});
		let x: number;
		let y: number;
		const kin = placed.length === 0 && n.id.startsWith("br:") ? treeSeed(n.id, options, edges, anchors) : null;
		if (placed.length > 0) {
			x = meanOf(placed, (p) => p.x) + (rand() - 0.5) * 8;
			y = meanOf(placed, (p) => p.y) + (rand() - 0.5) * 8;
		} else if (kin) {
			// A branch node of a workspace starts inside its group, fanned round the spot beside its workspace's dom: node, so the group pull has little to do.
			const theta = rand() * FULL_TURN;
			const dist = 20 + rand() * kin.spread;
			x = kin.center.x + dist * Math.cos(theta);
			y = kin.center.y + dist * Math.sin(theta);
		} else if (hasCore) {
			const theta = rand() * FULL_TURN;
			const dist = rim + rand() * 8;
			x = ORIGIN.x + dist * Math.cos(theta);
			y = ORIGIN.y + dist * Math.sin(theta);
		} else {
			x = 100 * (rand() - 0.5);
			y = 100 * (rand() - 0.5);
		}
		if (x === 0 && y === 0) x += 0.5;
		start.set(n.id, { x, y });
		// Only an isolated rim node is held at its seed; one with links must be free to move as its neighbours settle.
		if (hasCore && placed.length === 0 && ownLinks.length === 0) anchors.set(n.id, { x, y });
		// A branch node seeded inside its group is held there too: left free, the repulsion of the crowded group ejects the whole tree.
		if (kin) anchors.set(n.id, { x, y });
	}

	const bodies: LayoutNode[] = nodes.map((n) => {
		const s = start.get(n.id)!;
		return { id: n.id, x: s.x, y: s.y };
	});
	const levels = options.depthAnchor && { ...options.depthAnchor, center: options.depthAnchor.center ?? ORIGIN };
	const sim = createGraphSimulation(bodies, edges, {
		gravity: { ...ORIGIN, strength: options.gravityStrength ?? (hasCore ? INCREMENTAL_GRAVITY : BOOTSTRAP_GRAVITY) },
		homeRepel: { ...ORIGIN, radius: HOME_CLEAR_RADIUS },
		depSprings: options.depSprings,
		linkLengths: options.linkLengths,
		clusterPull: options.clusters && { clusters: options.clusters, strength: options.clusterPullStrength ?? CLUSTER_PULL_STRENGTH },
		groupPull: options.groups && { groups: options.groups, strength: options.groupPullStrength ?? GROUP_PULL_STRENGTH },
		depthAnchor: levels,
	});

	const depthMode = levels?.mode ?? "off";
	const tugBack = hasCore && retention < 1;
	const blend = (from: number, to: number) => from + (to - from) * retention;
	for (let step = 0; step < ticks; step++) {
		sim.tick();
		if (!tugBack) continue;
		for (const n of bodies) {
			const home = anchors.get(n.id);
			const pinned = (n.fx ?? null) !== null || (n.fy ?? null) !== null;
			if (!home || pinned) continue;
			const cx = n.x ?? 0;
			const cy = n.y ?? 0;
			const byDepth = levels !== undefined && depthMode !== "off" && levels.depths.has(n.id);
			if (byDepth && depthMode === "radial") {
				const mid = levels.center!;
				const homeAngle = Math.atan2(home.y - mid.y, home.x - mid.x);
				const angle = homeAngle + shortestArc(Math.atan2(cy - mid.y, cx - mid.x), homeAngle) * retention;
				const radius = Math.hypot(cx - mid.x, cy - mid.y);
				n.x = mid.x + radius * Math.cos(angle);
				n.y = mid.y + radius * Math.sin(angle);
				continue;
			}
			n.x = blend(home.x, cx);
			if (!(byDepth && depthMode === "vertical")) n.y = blend(home.y, cy);
		}
	}
	// The pull-back may have dragged nodes onto home again, so finish with one smooth outward push.
	settleAroundHome(bodies, ORIGIN, HOME_CLEAR_RADIUS);
	const result = new Map<string, Position>();
	for (const n of bodies) result.set(n.id, { x: n.x ?? 0, y: n.y ?? 0 });
	return result;
}
