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
	/** World-unit gap separating one hierarchy level from the next. */
	spacing: number;
	/** Depth of each node by id; a node missing here is left unanchored. */
	depths: ReadonlyMap<string, number>;
	/** Baseline of the rows, or the middle of the rings. Origin when omitted. */
	center?: { x: number; y: number };
	/** Ring radius used for depth 0 when mode is radial. */
	baseRadius?: number;
}

/** World units the Factory's two children keep between them (see the factoryApart force). */
export const FACTORY_CHILD_APART = 160;

/** Rest length of the Factory's links to its two children: short, so the Factory holds them (and their subtrees) close like a heavy hub. */
export const FACTORY_HUB_LINK = 90;
/** Rest length of the Factory → Work Items link: twice the hub link, so Work Items weighs less and stands further out than the Workspace (owner, work-wolfpack-31ef7Ct). */
export const FACTORY_WORK_LINK = 180;
/** The Factory's rest length to one child: Work Items stands further out than the Workspace. */
const factoryRest = (a: string, b: string): number => (a.startsWith("facw:") || b.startsWith("facw:") ? FACTORY_WORK_LINK : FACTORY_HUB_LINK);
/** A Factory hub link (fac→facw, fac→facs) keeps full strength: degree-splitting would let a big work tree stretch it.
 *  The domain → Factory link is NOT one: it weighs the same as a first-level section's link (owner, work-wolfpack-31ef7Ct). */
const isHubLink = (a: string, b: string): boolean => {
	const kind = (id: string) => id.slice(0, id.indexOf(":") + 1);
	const pair = [kind(a), kind(b)].sort().join();
	return pair === "fac:,facs:" || pair === "fac:,facw:";
};

export interface SimOptions {
	linkDistance?: number;
	/** Rest length per link, looked up as `from|to` in the edge's own direction; anything unlisted falls back to linkDistance. */
	linkLengths?: ReadonlyMap<string, number>;
	linkStrength?: number;
	chargeStrength?: number;
	alphaDecay?: number;
	velocityDecay?: number;
	gravity?: { x: number; y: number; strength: number };
	/** Gentle push-out around home for KB and work nodes inside the radius (home-repel.ts). Leave undefined to disable. */
	homeRepel?: { x: number; y: number; radius: number };
	/** Faint additional springs on dependency edges. Callers supply only edges within a Factory so KB placement stays as is. */
	depSprings?: { edges: ReadonlyArray<LayoutEdge>; strength?: number; distance?: number };
	/** Attraction to the centroid of a node's own cluster; zero strength or an empty list turns it off. */
	clusterPull?: { clusters: Members; strength: number };
	/** Domain groupings drawn together by a softer second centroid attraction; undefined or zero strength disables it. */
	groupPull?: { groups: Members; strength: number };
	/** Keeps nodes at their hierarchy level; disabled unless given. */
	depthAnchor?: DepthAnchor;
}

/** Which set each node belongs to (the last matching one wins); -1 when it is in none. */
function setIndexOf(nodes: ReadonlyArray<LayoutNode>, sets: Members): Int32Array {
	const lookup = new Map<string, number>();
	for (let s = 0; s < sets.length; s++) for (const id of sets[s]!.members) lookup.set(id, s);
	const out = new Int32Array(nodes.length);
	for (let i = 0; i < nodes.length; i++) out[i] = lookup.get(nodes[i]!.id) ?? -1;
	return out;
}

/** Add to a node's velocity. */
function kick(n: LayoutNode, ax: number, ay: number): void {
	n.vx = (n.vx ?? 0) + ax;
	n.vy = (n.vy ?? 0) + ay;
}

/** Pulls every node of a set (with two or more members) toward the set's mean position; `steer` picks the axes each node may use. */
function centroidForce(
	nodes: ReadonlyArray<LayoutNode>,
	sets: Members,
	strength: number,
	steer: (node: LayoutNode, i: number, dx: number, dy: number, gain: number) => void,
): (alpha: number) => void {
	const setOf = setIndexOf(nodes, sets);
	const total = sets.length;
	return (alpha) => {
		const mx = new Array<number>(total).fill(0);
		const my = new Array<number>(total).fill(0);
		const size = new Array<number>(total).fill(0);
		nodes.forEach((n, i) => {
			const s = setOf[i]!;
			if (s < 0) return;
			mx[s] = mx[s]! + (n.x ?? 0);
			my[s] = my[s]! + (n.y ?? 0);
			size[s] = size[s]! + 1;
		});
		const gain = alpha * strength;
		nodes.forEach((n, i) => {
			const s = setOf[i]!;
			if (s < 0 || size[s]! <= 1) return;
			steer(n, i, mx[s]! / size[s]! - (n.x ?? 0), my[s]! / size[s]! - (n.y ?? 0), gain);
		});
	};
}

/**
 * Builds the layout's force simulation: hierarchy links, charge, gravity, optional cluster and group attraction, dependency springs,
 * depth anchoring and the home repeller. The d3 simulation comes back stopped, updates `nodes` in place and is deterministic.
 */
export function createGraphSimulation(nodes: LayoutNode[], edges: ReadonlyArray<LayoutEdge>, options: SimOptions = {}): LayoutSimulation {
	const baseLength = options.linkDistance ?? LINK_DISTANCE;
	const ids = new Set(nodes.map((n) => n.id));
	const usable = edges.filter((e) => ids.has(e.from) && ids.has(e.to));
	const degrees = new Map<string, number>();
	const bump = (id: string) => degrees.set(id, (degrees.get(id) ?? 0) + 1);
	usable.forEach((e) => {
		bump(e.from);
		bump(e.to);
	});
	const perLink = options.linkLengths?.size ? options.linkLengths : undefined;
	const endId = (end: string | number | LayoutNode): string => (typeof end === "object" ? end.id : `${end}`);
	const linkData: SimLink[] = usable.map((e) => ({ source: e.from, target: e.to }));
	const baseStrength = options.linkStrength ?? LINK_STRENGTH;

	const sim = forceSimulation<LayoutNode>(nodes)
		.alphaDecay(options.alphaDecay ?? ALPHA_DECAY)
		.velocityDecay(options.velocityDecay ?? VELOCITY_DECAY)
		.stop();
	const linkForce = forceLink<LayoutNode, SimLink>(linkData).id((n) => n.id);
	linkForce.distance((l) => {
		const [a, b] = [endId(l.source), endId(l.target)];
		if (isHubLink(a, b)) return factoryRest(a, b);
		return perLink?.get(a + "|" + b) ?? baseLength;
	});
	linkForce.strength((l) => {
		if (isHubLink(endId(l.source), endId(l.target))) return baseStrength;
		const lowest = Math.min(degrees.get(endId(l.source)) ?? 1, degrees.get(endId(l.target)) ?? 1);
		return baseStrength / (lowest < 1 ? 1 : lowest);
	});
	sim.force("link", linkForce);
	sim.force("charge", forceManyBody<LayoutNode>().strength(options.chargeStrength ?? CHARGE_STRENGTH));

	// Depth anchoring decides which axes the ordinary pulls may touch for each node.
	const anchor = options.depthAnchor;
	const mode: DepthAnchorMode = anchor?.depths ? anchor.mode : "off";
	const leveled = nodes.map((n) => mode !== "off" && anchor!.depths.has(n.id));
	const origin = { x: anchor?.center?.x ?? 0, y: anchor?.center?.y ?? 0 };

	const grav = options.gravity;
	if (grav) {
		sim.force("gravity", (alpha: number) => {
			const gain = alpha * grav.strength;
			nodes.forEach((n, i) => {
				if (leveled[i] && mode === "radial") return;
				const ax = (grav.x - (n.x ?? 0)) * gain;
				const ay = leveled[i] && mode === "vertical" ? 0 : (grav.y - (n.y ?? 0)) * gain;
				kick(n, ax, ay);
			});
		});
	}

	const cluster = options.clusterPull;
	if (cluster && cluster.strength > 0 && cluster.clusters.length > 0) {
		sim.force(
			"clusterPull",
			centroidForce(nodes, cluster.clusters, cluster.strength, (n, i, dx, dy, gain) => {
				if (!leveled[i]) return kick(n, dx * gain, dy * gain);
				if (mode === "vertical") return kick(n, dx * gain, 0);
				// Radial rings fix the radius, so keep just the sideways component of the pull.
				const ox = (n.x ?? 0) - origin.x;
				const oy = (n.y ?? 0) - origin.y;
				const dist = Math.hypot(ox, oy);
				if (dist === 0) return;
				const tx = -oy / dist;
				const ty = ox / dist;
				const side = (dx * tx + dy * ty) * gain;
				kick(n, tx * side, ty * side);
			}),
		);
	}

	const springs = options.depSprings;
	if (springs && springs.edges.length > 0) {
		const stiff = springs.strength ?? DEP_SPRING_STRENGTH;
		const rest = springs.distance ?? baseLength;
		const slot = new Map<string, number>();
		nodes.forEach((n, i) => slot.set(n.id, i));
		const ends: number[][] = [];
		for (const e of springs.edges) {
			const from = slot.get(e.from);
			const to = slot.get(e.to);
			if (from === undefined || to === undefined || from === to) continue;
			ends.push([from, to]);
		}
		sim.force("depSprings", (alpha: number) => {
			ends.forEach(([fi, ti]) => {
				const src = nodes[fi!]!;
				const dst = nodes[ti!]!;
				const vx = (dst.x ?? 0) - (src.x ?? 0);
				const vy = (dst.y ?? 0) - (src.y ?? 0);
				const len = Math.hypot(vx, vy) || 1e-6;
				const scale = (1 - rest / len) * stiff * alpha;
				kick(src, vx * scale, vy * scale);
				kick(dst, -vx * scale, -vy * scale);
			});
		});
	}

	const groups = options.groupPull;
	if (groups && groups.strength > 0 && groups.groups.length > 0) {
		sim.force(
			"groupPull",
			centroidForce(nodes, groups.groups, groups.strength, (n, i, dx, dy, gain) => {
				if (!leveled[i]) return kick(n, dx * gain, dy * gain);
				if (mode === "vertical") kick(n, dx * gain, 0);
			}),
		);
	}

	if (anchor && mode !== "off" && anchor.strength > 0) {
		const ringBase = anchor.baseRadius ?? DEFAULT_DEPTH_BASE_RADIUS;
		sim.force("depthAnchor", (alpha: number) => {
			const gain = anchor.strength * alpha;
			nodes.forEach((n, i) => {
				if (!leveled[i]) return;
				const level = anchor.depths.get(n.id) ?? 0;
				const target = level * anchor.spacing;
				if (mode === "vertical") return kick(n, 0, (origin.y + target - (n.y ?? 0)) * gain);
				const ox = (n.x ?? 0) - origin.x;
				const oy = (n.y ?? 0) - origin.y;
				const dist = Math.hypot(ox, oy);
				// A node sitting exactly on the centre has no direction, so it is pushed along +x.
				const [dirX, dirY] = dist === 0 ? [1, 0] : [ox / dist, oy / dist];
				const push = (ringBase + target - dist) * gain;
				kick(n, dirX! * push, dirY! * push);
			});
		});
	}

	// The two children of a Factory (Work Items `facw:<d>`, Workspace `facs:<d>`) never sit on each other: a hard minimum distance, so both stay readable.
	const apart: Array<[LayoutNode, LayoutNode]> = [];
	for (const w of nodes) {
		if (!w.id.startsWith("facw:")) continue;
		const sib = nodes.find((n) => n.id === `facs:${w.id.slice(5)}`);
		if (sib) apart.push([w, sib]);
	}
	if (apart.length > 0) {
		sim.force("factoryApart", () => {
			for (const [p, q] of apart) {
				const dx = (q.x ?? 0) - (p.x ?? 0);
				const dy = (q.y ?? 0) - (p.y ?? 0);
				const len = Math.hypot(dx, dy);
				if (len >= FACTORY_CHILD_APART) continue;
				const [ux, uy] = len < 1e-6 ? [1, 0] : [dx / len, dy / len];
				const push = (FACTORY_CHILD_APART - len) * 0.1;
				kick(p, -ux * push, -uy * push);
				kick(q, ux * push, uy * push);
			}
		});
	}

	// The Factory is a heavy hub: each child is pulled back toward fac:<d> once it strays past the hub link, so a big subtree cannot drag it away.
	const tethers: Array<[LayoutNode, LayoutNode]> = [];
	for (const n of nodes) {
		if (!n.id.startsWith("facw:") && !n.id.startsWith("facs:")) continue;
		const hub = nodes.find((m) => m.id === `fac:${n.id.slice(5)}`);
		if (hub) tethers.push([hub, n]);
	}
	if (tethers.length > 0) {
		sim.force("factoryTether", () => {
			for (const [hub, child] of tethers) {
				const dx = (child.x ?? 0) - (hub.x ?? 0);
				const dy = (child.y ?? 0) - (hub.y ?? 0);
				const len = Math.hypot(dx, dy);
				const reach = factoryRest(hub.id, child.id) * 1.5;
				if (len <= reach) continue;
				const pull = (len - reach) * (child.id.startsWith("facw:") ? 0.15 : 0.3);
				kick(child, (-dx / len) * pull, (-dy / len) * pull);
				kick(hub, (dx / len) * pull * 0.5, (dy / len) * pull * 0.5);
			}
		});
	}

	// Added last so it acts on the velocities every other force produced in this tick.
	const home = options.homeRepel;
	if (home) sim.force("homeRepel", homeRepelForce(nodes, home.x, home.y, home.radius));
	return sim;
}
