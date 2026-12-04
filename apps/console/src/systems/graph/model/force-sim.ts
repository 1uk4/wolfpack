import { forceLink, forceManyBody, forceSimulation, type Simulation, type SimulationLinkDatum } from "d3-force";
import { DEP_SPRING_STRENGTH } from "./dep-palette.ts";
import { homeRepelForce } from "./home-repel.ts";
import {
	ALPHA_DECAY,
	CHARGE_STRENGTH,
	DEFAULT_DEPTH_BASE_RADIUS,
	LINK_DISTANCE,
	LINK_STRENGTH,
	VELOCITY_DECAY,
	type DepthAnchorMode,
	type LayoutEdge,
	type LayoutNode,
} from "./layout-constants.ts";

export type SimLink = SimulationLinkDatum<LayoutNode>;
export type LayoutSimulation = Simulation<LayoutNode, SimLink>;

type Members = ReadonlyArray<{ members: ReadonlyArray<string> }>;

export interface DepthAnchor {
	mode: DepthAnchorMode;
	strength: number;
	/** Distance between consecutive hierarchy levels (world units). */
	spacing: number;
	/** Hierarchy depth per node id (nodes absent from the map are not anchored). */
	depths: ReadonlyMap<string, number>;
	/** The row baseline / ring centre; defaults to the origin. */
	center?: { x: number; y: number };
	/** Radius of depth 0 in radial mode. */
	baseRadius?: number;
}

export interface SimOptions {
	linkDistance?: number;
	/** Per-link rest lengths, keyed `from|to` (the edge's own direction). Links absent from the map use linkDistance. */
	linkLengths?: ReadonlyMap<string, number>;
	linkStrength?: number;
	chargeStrength?: number;
	alphaDecay?: number;
	velocityDecay?: number;
	gravity?: { x: number; y: number; strength: number };
	/** Soft repeller at home: pushes KB and work nodes away within this radius (see home-repel.ts). Absent = off. */
	homeRepel?: { x: number; y: number; radius: number };
	/** Weak extra springs along dependency edges (callers pass only edges inside a Factory, so the KB layout is untouched). */
	depSprings?: { edges: ReadonlyArray<LayoutEdge>; strength?: number; distance?: number };
	/** Pull toward the own cluster's centroid. Strength 0 or no clusters = off. */
	clusterPull?: { clusters: Members; strength: number };
	/** Visual groups of domains: a gentler second centroid pull. Absent or strength 0 = off. */
	groupPull?: { groups: Members; strength: number };
	/** Hierarchy-depth anchoring. Off by default. */
	depthAnchor?: DepthAnchor;
}

/** Index of the (last) set a node id belongs to, -1 when none. */
function membership(nodes: ReadonlyArray<LayoutNode>, sets: Members): Int32Array {
	const byId = new Map<string, number>();
	sets.forEach((s, i) => {
		for (const id of s.members) byId.set(id, i);
	});
	return Int32Array.from(nodes, (n) => byId.get(n.id) ?? -1);
}

/** A force that moves each member toward its set's centroid; `apply` decides which axes a node may use. */
function centroidForce(
	nodes: ReadonlyArray<LayoutNode>,
	sets: Members,
	strength: number,
	apply: (node: LayoutNode, i: number, dx: number, dy: number, k: number) => void,
): (alpha: number) => void {
	const owner = membership(nodes, sets);
	const sumX = new Float64Array(sets.length);
	const sumY = new Float64Array(sets.length);
	const count = new Float64Array(sets.length);
	return (alpha) => {
		sumX.fill(0);
		sumY.fill(0);
		count.fill(0);
		for (let i = 0; i < nodes.length; i++) {
			const s = owner[i]!;
			if (s < 0) continue;
			sumX[s] = sumX[s]! + (nodes[i]!.x ?? 0);
			sumY[s] = sumY[s]! + (nodes[i]!.y ?? 0);
			count[s] = count[s]! + 1;
		}
		const k = strength * alpha;
		for (let i = 0; i < nodes.length; i++) {
			const s = owner[i]!;
			if (s < 0 || count[s]! < 2) continue;
			const n = nodes[i]!;
			apply(n, i, sumX[s]! / count[s]! - (n.x ?? 0), sumY[s]! / count[s]! - (n.y ?? 0), k);
		}
	};
}

/**
 * The shared force simulation: hierarchy links, many-body repulsion, gravity, optional cluster and group pulls, dependency springs,
 * depth anchoring and the home repeller. Returns a stopped d3 simulation that mutates `nodes` in place and is deterministic.
 */
export function createGraphSimulation(nodes: LayoutNode[], edges: ReadonlyArray<LayoutEdge>, options: SimOptions = {}): LayoutSimulation {
	const linkDistance = options.linkDistance ?? LINK_DISTANCE;
	const known = new Set(nodes.map((n) => n.id));
	const live = edges.filter((e) => known.has(e.from) && known.has(e.to));
	const degree = new Map<string, number>();
	for (const e of live) {
		degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
		degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
	}
	const lengths = options.linkLengths && options.linkLengths.size > 0 ? options.linkLengths : undefined;
	const links: SimLink[] = live.map((e) => ({ source: e.from, target: e.to }));
	const idOf = (end: string | number | LayoutNode): string => (typeof end === "object" ? end.id : String(end));

	const sim = forceSimulation<LayoutNode>(nodes).alphaDecay(options.alphaDecay ?? ALPHA_DECAY).velocityDecay(options.velocityDecay ?? VELOCITY_DECAY).stop();
	const strength = options.linkStrength ?? LINK_STRENGTH;
	sim.force(
		"link",
		forceLink<LayoutNode, SimLink>(links)
			.id((n) => n.id)
			.distance((l) => lengths?.get(`${idOf(l.source)}|${idOf(l.target)}`) ?? linkDistance)
			.strength((l) => strength / Math.max(1, Math.min(degree.get(idOf(l.source)) ?? 1, degree.get(idOf(l.target)) ?? 1))),
	);
	sim.force("charge", forceManyBody<LayoutNode>().strength(options.chargeStrength ?? CHARGE_STRENGTH));

	// Depth anchoring decides which nodes the plain pulls may move on which axis.
	const da = options.depthAnchor;
	const mode: DepthAnchorMode = da?.depths ? da.mode : "off";
	const covered = Uint8Array.from(nodes, (n) => (mode !== "off" && da!.depths.has(n.id) ? 1 : 0));
	const cx = da?.center?.x ?? 0;
	const cy = da?.center?.y ?? 0;

	const g = options.gravity;
	if (g) sim.force("gravity", (alpha: number) => {
		const k = g.strength * alpha;
		for (let i = 0; i < nodes.length; i++) {
			if (covered[i] && mode === "radial") continue;
			const n = nodes[i]!;
			n.vx = (n.vx ?? 0) + (g.x - (n.x ?? 0)) * k;
			if (!(covered[i] && mode === "vertical")) n.vy = (n.vy ?? 0) + (g.y - (n.y ?? 0)) * k;
		}
	});

	const cp = options.clusterPull;
	if (cp && cp.strength > 0 && cp.clusters.length > 0) {
		sim.force(
			"clusterPull",
			centroidForce(nodes, cp.clusters, cp.strength, (n, i, dx, dy, k) => {
				if (!covered[i]) {
					n.vx = (n.vx ?? 0) + dx * k;
					n.vy = (n.vy ?? 0) + dy * k;
				} else if (mode === "vertical") {
					n.vx = (n.vx ?? 0) + dx * k;
				} else {
					// Radial: the rings own the radius, so only the tangential part of the pull applies.
					const rx = (n.x ?? 0) - cx;
					const ry = (n.y ?? 0) - cy;
					const r = Math.hypot(rx, ry);
					if (r === 0) return;
					const along = (dx * -ry + dy * rx) / r;
					n.vx = (n.vx ?? 0) + (-ry / r) * along * k;
					n.vy = (n.vy ?? 0) + (rx / r) * along * k;
				}
			}),
		);
	}

	const ds = options.depSprings;
	if (ds && ds.edges.length > 0) {
		const stiffness = ds.strength ?? DEP_SPRING_STRENGTH;
		const rest = ds.distance ?? linkDistance;
		const index = new Map(nodes.map((n, i) => [n.id, i]));
		const pairs: Array<[number, number]> = [];
		for (const e of ds.edges) {
			const a = index.get(e.from);
			const b = index.get(e.to);
			if (a !== undefined && b !== undefined && a !== b) pairs.push([a, b]);
		}
		sim.force("depSprings", (alpha: number) => {
			for (const [ai, bi] of pairs) {
				const a = nodes[ai]!;
				const b = nodes[bi]!;
				const dx = (b.x ?? 0) - (a.x ?? 0);
				const dy = (b.y ?? 0) - (a.y ?? 0);
				const d = Math.hypot(dx, dy) || 1e-6;
				const f = ((d - rest) / d) * stiffness * alpha;
				a.vx = (a.vx ?? 0) + dx * f;
				a.vy = (a.vy ?? 0) + dy * f;
				b.vx = (b.vx ?? 0) - dx * f;
				b.vy = (b.vy ?? 0) - dy * f;
			}
		});
	}

	const gp = options.groupPull;
	if (gp && gp.strength > 0 && gp.groups.length > 0) {
		sim.force(
			"groupPull",
			centroidForce(nodes, gp.groups, gp.strength, (n, i, dx, dy, k) => {
				if (covered[i] && mode !== "vertical") return;
				n.vx = (n.vx ?? 0) + dx * k;
				if (!covered[i]) n.vy = (n.vy ?? 0) + dy * k;
			}),
		);
	}

	if (da && mode !== "off" && da.strength > 0) {
		const baseRadius = da.baseRadius ?? DEFAULT_DEPTH_BASE_RADIUS;
		sim.force("depthAnchor", (alpha: number) => {
			const k = da.strength * alpha;
			for (let i = 0; i < nodes.length; i++) {
				if (!covered[i]) continue;
				const n = nodes[i]!;
				const depth = da.depths.get(n.id) ?? 0;
				if (mode === "vertical") {
					n.vy = (n.vy ?? 0) + (cy + depth * da.spacing - (n.y ?? 0)) * k;
				} else {
					const rx = (n.x ?? 0) - cx;
					const ry = (n.y ?? 0) - cy;
					const r = Math.hypot(rx, ry);
					const ux = r === 0 ? 1 : rx / r;
					const uy = r === 0 ? 0 : ry / r;
					const pull = (baseRadius + depth * da.spacing - r) * k;
					n.vx = (n.vx ?? 0) + ux * pull;
					n.vy = (n.vy ?? 0) + uy * pull;
				}
			}
		});
	}

	// Registered LAST so it sees the velocity every other force has added this tick.
	if (options.homeRepel) {
		const h = options.homeRepel;
		sim.force("homeRepel", homeRepelForce(nodes, h.x, h.y, h.radius));
	}
	return sim;
}
