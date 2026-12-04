import { createGraphSimulation, type DepthAnchor, type SimOptions } from "./force-sim.ts";
import type { Position } from "./geometry.ts";
import { settleAroundHome } from "./home-repel.ts";
import { BOOTSTRAP_GRAVITY, CLUSTER_PULL_STRENGTH, GROUP_PULL_STRENGTH, HOME_CLEAR_RADIUS, INCREMENTAL_GRAVITY, RIM_SPACING, type LayoutEdge, type LayoutNode } from "./layout-constants.ts";
import { seededRandom } from "./seeded-random.ts";

type Members = ReadonlyArray<{ members: ReadonlyArray<string> }>;

export interface IncrementalLayoutOptions {
	/** Simulation ticks (default 300). */
	ticks?: number;
	/** How much of a stored node's drift from its stored spot survives each tick (default 0.85; 1 or more switches the pull-back off). */
	anchorRetention?: number;
	gravityStrength?: number;
	/** Cluster partition (the active grouping: domains or sections). Absent = no cluster pull. */
	clusters?: Members;
	clusterPullStrength?: number;
	/** Visual domain groups (gentle second pull, see SimOptions.groupPull). */
	groups?: Members;
	groupPullStrength?: number;
	/** Hierarchy-depth anchoring; `center` defaults to the origin. */
	depthAnchor?: DepthAnchor;
	/** Dependency springs inside a Factory (see SimOptions.depSprings). */
	depSprings?: SimOptions["depSprings"];
	/** Per-link rest lengths (see SimOptions.linkLengths). */
	linkLengths?: SimOptions["linkLengths"];
}

const ORIGIN = { x: 0, y: 0 };
const TAU = Math.PI * 2;

/** Where a node with no stored position starts, and the rim radius new nodes without neighbours are placed on. */
function rimRadiusOf(anchors: ReadonlyMap<string, Position>, adjacency: ReadonlyMap<string, string[]>, count: number): number {
	const all = [...anchors.values()];
	const connected = [...anchors].filter(([id]) => (adjacency.get(id)?.length ?? 0) > 0).map(([, p]) => p);
	let radius: number;
	if (connected.length > 0) {
		const cx = all.reduce((s, p) => s + p.x, 0) / all.length;
		const cy = all.reduce((s, p) => s + p.y, 0) / all.length;
		radius = 1.7 * (connected.reduce((s, p) => s + Math.hypot(p.x - cx, p.y - cy), 0) / connected.length);
	} else {
		const xs = all.map((p) => p.x);
		const ys = all.map((p) => p.y);
		const half = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2;
		radius = 1.15 * half;
	}
	return Math.min(radius, RIM_SPACING * Math.sqrt(count) + 100) + 4;
}

/** The angle difference a - b folded into (-π, π]. */
function arc(a: number, b: number): number {
	let d = (a - b) % TAU;
	if (d > Math.PI) d -= TAU;
	if (d <= -Math.PI) d += TAU;
	return d;
}

/**
 * Settle `nodes` around their stored positions: stored nodes start where they were and are pulled back toward that spot
 * a little each tick; new nodes are seeded next to their neighbours (else on the rim, else scattered) and the whole thing
 * is run for a fixed number of ticks, then cleared off the home icon. Deterministic: seeds come from the node ids.
 */
export function incrementalLayout(nodes: ReadonlyArray<{ id: string }>, edges: ReadonlyArray<LayoutEdge>, previous: ReadonlyMap<string, Position>, options: IncrementalLayoutOptions = {}): Map<string, Position> {
	const ticks = options.ticks ?? 300;
	const retention = options.anchorRetention ?? 0.85;
	const anchors = new Map<string, Position>();
	for (const n of nodes) {
		const p = previous.get(n.id);
		if (p) anchors.set(n.id, { x: p.x, y: p.y });
	}
	const core = anchors.size > 0;

	const adjacency = new Map<string, string[]>();
	for (const e of edges) {
		(adjacency.get(e.from) ?? adjacency.set(e.from, []).get(e.from)!).push(e.to);
		(adjacency.get(e.to) ?? adjacency.set(e.to, []).get(e.to)!).push(e.from);
	}
	const rim = core ? rimRadiusOf(anchors, adjacency, nodes.length) : 0;

	const seeds = new Map<string, Position>();
	const fresh = new Set<string>();
	for (const n of nodes) {
		const stored = anchors.get(n.id);
		if (stored) {
			seeds.set(n.id, stored);
			continue;
		}
		fresh.add(n.id);
		const rand = seededRandom(n.id);
		const near = (adjacency.get(n.id) ?? []).map((id) => anchors.get(id)).filter((p): p is Position => p !== undefined);
		let x: number;
		let y: number;
		if (near.length > 0) {
			x = near.reduce((s, p) => s + p.x, 0) / near.length + (rand() - 0.5) * 8;
			y = near.reduce((s, p) => s + p.y, 0) / near.length + (rand() - 0.5) * 8;
		} else if (core) {
			const angle = rand() * TAU;
			const radius = rim + rand() * 8;
			x = ORIGIN.x + Math.cos(angle) * radius;
			y = ORIGIN.y + Math.sin(angle) * radius;
			// Only a TRUE orphan stays put: a node with links (its neighbours are new too) must be free to settle.
			if ((adjacency.get(n.id)?.length ?? 0) === 0) anchors.set(n.id, { x, y });
		} else {
			x = (rand() - 0.5) * 100;
			y = (rand() - 0.5) * 100;
		}
		if (x === 0 && y === 0) x = 0.5;
		seeds.set(n.id, { x, y });
	}

	const simNodes: LayoutNode[] = nodes.map((n) => ({ id: n.id, x: seeds.get(n.id)!.x, y: seeds.get(n.id)!.y }));
	const depth = options.depthAnchor ? { ...options.depthAnchor, center: options.depthAnchor.center ?? ORIGIN } : undefined;
	const sim = createGraphSimulation(simNodes, edges, {
		gravity: { x: ORIGIN.x, y: ORIGIN.y, strength: options.gravityStrength ?? (core ? INCREMENTAL_GRAVITY : BOOTSTRAP_GRAVITY) },
		homeRepel: { x: ORIGIN.x, y: ORIGIN.y, radius: HOME_CLEAR_RADIUS },
		depSprings: options.depSprings,
		linkLengths: options.linkLengths,
		clusterPull: options.clusters ? { clusters: options.clusters, strength: options.clusterPullStrength ?? CLUSTER_PULL_STRENGTH } : undefined,
		groupPull: options.groups ? { groups: options.groups, strength: options.groupPullStrength ?? GROUP_PULL_STRENGTH } : undefined,
		depthAnchor: depth,
	});

	const mode = depth?.mode ?? "off";
	const pullBack = core && retention < 1;
	for (let t = 0; t < ticks; t++) {
		sim.tick();
		if (!pullBack) continue;
		for (const n of simNodes) {
			const a = anchors.get(n.id);
			if (!a || (n.fx ?? null) !== null || (n.fy ?? null) !== null) continue;
			const x = n.x ?? 0;
			const y = n.y ?? 0;
			const levelled = depth !== undefined && mode !== "off" && depth.depths.has(n.id);
			if (levelled && mode === "vertical") {
				n.x = a.x + (x - a.x) * retention;
			} else if (levelled && mode === "radial") {
				const c = depth!.center!;
				const r = Math.hypot(x - c.x, y - c.y);
				const theta = Math.atan2(a.y - c.y, a.x - c.x) + arc(Math.atan2(y - c.y, x - c.x), Math.atan2(a.y - c.y, a.x - c.x)) * retention;
				n.x = c.x + Math.cos(theta) * r;
				n.y = c.y + Math.sin(theta) * r;
			} else {
				n.x = a.x + (x - a.x) * retention;
				n.y = a.y + (y - a.y) * retention;
			}
		}
	}
	// The pull-back can drag a node back toward its stored spot, on top of home: one smooth monotone push (no projection).
	settleAroundHome(simNodes, ORIGIN, HOME_CLEAR_RADIUS);
	return new Map(simNodes.map((n) => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }]));
}
