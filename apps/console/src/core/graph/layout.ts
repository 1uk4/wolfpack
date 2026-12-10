/**
 * The layout engine — d3-force, everywhere (DECIDED 2026-09-13).
 *
 * One engine owns the equilibrium: the incremental settle AND
 * the live drag physics run the SAME force set (links as springs, charge
 * repulsion, weak gravity), so the stored positions and the transient
 * simulation agree on what "resting" means. (FA2 was replaced after a
 * research round: it has no annealing/pinning/settle model and mixing it
 * with a different live engine visibly re-flows the graph on every drag.)
 *
 * Layout EVOLVES instead of reshuffling (Option A): each settle warm-starts
 * from the stored positions and spring-ties every previously-positioned
 * node toward its anchor (a per-node anchor force). New nodes seed near
 * their positioned neighbors; orphans seed on the rim OUTSIDE the core and
 * are anchored there.
 *
 * Design constraints (kept deliberately, for live physics):
 *  - PURE: no fs, no server types — this module runs server-side (the
 *    merge settle) and in the browser (the live simulation, via the core
 *    barrel). A pinned node is just fx/fy; an anchored node is a spring.
 *  - DETERMINISTIC: seeds derive from node id; d3-force ticks are
 *    deterministic — same inputs, same layout.
 */

import {
	forceSimulation,
	forceLink,
	forceManyBody,
	forceX,
	forceY,
	type Simulation,
	type SimulationLinkDatum,
	type SimulationNodeDatum,
} from "d3-force";
import type { Position } from "../../shared/contracts.ts";
import { seededRandom } from "../../shared/thread/question-core.ts";
import { DEP_SPRING_STRENGTH } from "./dep-palette.ts";
import { HOME_CLEAR_RADIUS, homeRepelForce, settleAroundHome } from "./home-repel.ts";

export { HOME_CLEAR_RADIUS };

/** A node the d3 simulation mutates (x/y/vx/vy; fx/fy = pinned). */
export interface LayoutNode extends SimulationNodeDatum {
	id: string;
}

/** A link as d3 sees it (id strings resolve to node refs on init). */
type SimLink = SimulationLinkDatum<LayoutNode>;

/** How hierarchy depth is expressed spatially (domain 0 → section 1 →
 *  entry 2 → work 3 → den topic 4; the KB graph supplies each node's depth).
 *  `vertical`: levels are horizontal rows, domains on top, deeper kinds below.
 *  `radial`: levels are concentric rings, domains at the center.
 *  `off`: the free layout (the default). */
export type DepthAnchorMode = "off" | "vertical" | "radial";

interface DepthAnchor {
	mode: DepthAnchorMode;
	/** Anchor pull toward the level (same units as clusterPull). */
	strength: number;
	/** Distance between consecutive hierarchy levels (world units). */
	spacing: number;
	/** Hierarchy depth per node id (nodes absent from the map are not
	 *  anchored). */
	depths: ReadonlyMap<string, number>;
	/** Baseline point: vertical mode uses .y as the depth-0 line; radial
	 *  mode uses the full point as the ring center. Default (0,0). */
	center?: { x: number; y: number };
	/** Inner ring radius (radial only; depth-0 nodes sit at this ring). */
	baseRadius?: number;
}

export interface SimOptions {
	/** Link spring rest length (world units). */
	linkDistance?: number;
	/** Per-link rest lengths, keyed `from|to` (the edge's own direction).
	 *  Links absent from the map use linkDistance. */
	linkLengths?: ReadonlyMap<string, number>;
	/** Link spring stiffness MULTIPLIER (1 = d3's default
	 *  1/min(degree) stiffness). */
	linkStrength?: number;
	/** Many-body repulsion strength (negative). */
	chargeStrength?: number;
	/** Center-of-mass gravity: pulls loose components inward. Weak —
	 *  anchors, not gravity, hold the evolved layout's frame. */
	gravity?: { x: number; y: number; strength: number };
	/** Soft repeller at home: pushes KB and work nodes away within this radius (see home-repel.ts). Absent = off. */
	homeRepel?: { x: number; y: number; radius: number };
	/** Alpha decay per tick — higher = snappier settle. The merge settle
	 *  uses d3's default 0.0228 (~300 ticks); the live sim passes ~0.05. */
	alphaDecay?: number;
	/** Velocity damping per tick (d3 default 0.4). Higher = more friction. */
	velocityDecay?: number;
	/** Hierarchy-depth anchoring (see DepthAnchor). Off by default. */
	depthAnchor?: DepthAnchor;
	/** Weak extra springs along dependency edges (callers pass only edges
	 *  inside a Factory, so the KB layout is untouched). */
	depSprings?: { edges: ReadonlyArray<LayoutEdge>; strength?: number; distance?: number };
	/** Cluster centroid pull (the "virtual node" without the node):
	 *  members of each cluster accelerate toward their own cluster's
	 *  centroid. Two O(n) passes per tick — cheaper than a real virtual
	 *  node (which would need one extra link spring per member plus a
	 *  maintained position). Strength 0 or absent = force off.
	 *  Callers supply the partition (the active grouping). */
	clusterPull?: {
		clusters: ReadonlyArray<{ members: ReadonlyArray<string> }>;
		strength: number;
	};
	/** Visual groups of domains (work-wolfpack-FnzgC6g): a GENTLE second centroid pull toward the whole group's centre, so the
	 *  group's domains sit together. Members are every node of the group's domains. Absent or strength 0 = off. */
	groupPull?: {
		groups: ReadonlyArray<{ members: ReadonlyArray<string> }>;
		strength: number;
	};
}

/** Link input: edges are undirected for layout purposes. */
export interface LayoutEdge {
	from: string;
	to: string;
}

export const LINK_DISTANCE = 40;
/** Work-hierarchy link rest length (parent → child work node):
 *  base + k·sqrt(descendants of the child), capped. Leaves (tasks) get
 *  `base`; a feature with 11 tasks ≈ 86; the cap keeps huge subtrees sane. */
export const WORK_LINK = { base: 40, k: 14, cap: 160 } as const;
export function subtreeLinkLength(descendants: number, c: { base: number; k: number; cap: number } = WORK_LINK): number {
	return Math.min(c.cap, c.base + c.k * Math.sqrt(Math.max(0, descendants)));
}
export const CHARGE_STRENGTH = -240; // 2026-09-17: −120 → −240 (user: repulsion default too weak); the default is shared with render-settings (gm-centered in CHARGE_RANGE).
/** Per-tick anchor re-blend: fraction of an anchored node's displacement
 *  from its previous position that SURVIVES each tick. 0.85 = gentle
 *  evolution where forces are strong, stillness where they are not —
 *  the exact FA2-era constant. Position-space (alpha-independent), so it
 *  cannot be overpowered by d3's long-range link springs the way a force-
 *  space anchor can (forceLink is a Hooke spring: strength*(d-L)*alpha). */
const ANCHOR_RETENTION = 0.85;
/** Gravity strengths. d3 manyBody repulsion falls off as 1/d, so two
 *  20-node blobs at distance d push with ~n1*n2*|charge|/d; cluster
 *  spacing settles where that equals g*d*n/2 — g=0.03 lands clusters
 *  ~400 world units apart (the FA2-era density), and the anchor re-blend
 *  (position-space, alpha-independent) keeps gravity's transient sag
 *  from ever moving an anchored node at rest. */
const BOOTSTRAP_GRAVITY = 0.2;
/** Exported: the live sim reuses this so its rest state matches the
 *  server settle's equilibrium (one engine, one rest). */
export const INCREMENTAL_GRAVITY = 0.12;
/** Units per sqrt(node) that cap the rim radius (healthy layouts run ~22; 30 leaves headroom). */
const RIM_SPACING = 30;
/** Exported: default cluster-centroid pull strength (tuned by replay —
 *  compact enough to read as blobs, weak enough that cluster shape is
 *  still the edge network's). */
export const CLUSTER_PULL_STRENGTH = 0.15;
/** Default group pull: a fifth of the cluster pull, enough to keep a group's domains neighbours without squeezing them. */
export const GROUP_PULL_STRENGTH = 0.03;

/**
 * The one force set. Returns a STOPPED simulation — callers drive it
 * manually (tick-per-frame live, or a bounded tick loop when settling).
 * Deterministic; mutates `nodes` in place (d3 semantics: impure by design,
 * zero per-tick allocation).
 */
export function createGraphSimulation(
	nodes: LayoutNode[],
	edges: ReadonlyArray<LayoutEdge>,
	options: SimOptions = {},
): Simulation<LayoutNode, SimLink> {
	// Link stiffness: d3's default is 1/min(deg) (degree-scaled springs).
	// linkStrength multiplies it, so 1 = unchanged default behavior.
	const degree = new Map<string, number>();
	for (const e of edges) {
		degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
		degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
	}
	const linkStrength = options.linkStrength ?? 1;
	const linkDistance = options.linkDistance ?? LINK_DISTANCE;
	const lengths = options.linkLengths && options.linkLengths.size > 0 ? options.linkLengths : undefined;

	const sim = forceSimulation<LayoutNode, SimLink>(nodes)
		.force(
			"link",
			forceLink<LayoutNode, SimLink>(
				edges.map((e) => ({ source: e.from, target: e.to })),
			)
				.id((d) => d.id)
				.distance(
					lengths
						? (l) => lengths.get(`${(l.source as LayoutNode).id}|${(l.target as LayoutNode).id}`) ?? linkDistance
						: linkDistance,
				)
				.strength(
					(l) =>
						(linkStrength * 1) /
						Math.min(degree.get((l.source as LayoutNode).id) ?? 1, degree.get((l.target as LayoutNode).id) ?? 1),
				),
		)
		.force("charge", forceManyBody<LayoutNode>().strength(options.chargeStrength ?? CHARGE_STRENGTH))
		.alphaDecay(options.alphaDecay ?? 0.0228)
		.velocityDecay(options.velocityDecay ?? 0.4)
		.stop();

	// Dependency springs: a hand-rolled, fixed-strength (NOT degree-scaled)
	// Hooke spring per edge, far weaker than the hierarchy links. Edges with
	// an unknown endpoint are ignored.
	const ds = options.depSprings;
	if (ds && ds.edges.length > 0) {
		const strength = ds.strength ?? DEP_SPRING_STRENGTH;
		const rest = ds.distance ?? linkDistance;
		const idx = new Map(nodes.map((n, i) => [n.id, i]));
		const pairs: Array<[number, number]> = [];
		for (const e of ds.edges) {
			const a = idx.get(e.from);
			const b = idx.get(e.to);
			if (a !== undefined && b !== undefined && a !== b) pairs.push([a, b]);
		}
		sim.force("depSprings", (alpha: number) => {
			for (const [ai, bi] of pairs) {
				const a = nodes[ai]!;
				const b = nodes[bi]!;
				const dx = (b.x ?? 0) - (a.x ?? 0);
				const dy = (b.y ?? 0) - (a.y ?? 0);
				const d = Math.hypot(dx, dy) || 1e-6;
				const f = ((d - rest) / d) * strength * alpha;
				a.vx = (a.vx ?? 0) + dx * f;
				a.vy = (a.vy ?? 0) + dy * f;
				b.vx = (b.vx ?? 0) - dx * f;
				b.vy = (b.vy ?? 0) - dy * f;
			}
		});
	}

	// Gravity, mode-projected: in vertical mode the depth force OWNS the
	// y axis, so gravity goes x-only (it would fight the level lines); in
	// radial mode a center pull is purely radial and would fight the
	// rings, so it is dropped entirely (rings already bound the radius).
	// Only nodes the depth map covers are projected; the rest keep the
	// regular pull.
	const da = options.depthAnchor;
	const mode = da?.mode ?? "off";
	const depths = da?.depths;
	const anchored = new Uint8Array(nodes.length);
	if (mode !== "off" && depths) {
		nodes.forEach((n, i) => {
			if (depths.has(n.id)) anchored[i] = 1;
		});
	}
	const g = options.gravity;
	if (g && mode === "off") {
		sim.force("x", forceX<LayoutNode>(g.x).strength(g.strength));
		sim.force("y", forceY<LayoutNode>(g.y).strength(g.strength));
	} else if (g) {
		sim.force("gravity", (alpha: number) => {
			for (let i = 0; i < nodes.length; i++) {
				const n = nodes[i]!;
				if (!anchored[i]) {
					n.vx = (n.vx ?? 0) + (g.x - (n.x ?? 0)) * g.strength * alpha;
					n.vy = (n.vy ?? 0) + (g.y - (n.y ?? 0)) * g.strength * alpha;
				} else if (mode === "vertical") {
					n.vx = (n.vx ?? 0) + (g.x - (n.x ?? 0)) * g.strength * alpha;
				}
				// radial + anchored: nothing — the rings own the radius.
			}
		});
	}

	// Cluster centroid pull: the membership index is resolved ONCE (nodes
	// don't change clusters mid-sim); each tick is two allocation-free
	// O(n) passes (sum, then pull). Singletons (<2 members) skip themselves.
	const cp = options.clusterPull;
	if (cp && cp.strength > 0 && cp.clusters.length > 0) {
		const clusterIdx = new Map<string, number>();
		cp.clusters.forEach((c, i) => {
			for (const id of c.members) clusterIdx.set(id, i);
		});
		const nodeCluster = nodes.map((n) => clusterIdx.get(n.id) ?? -1);
		const k = cp.clusters.length;
		const sumX = new Float64Array(k);
		const sumY = new Float64Array(k);
		const cnt = new Float64Array(k);
		const strength = cp.strength;
		// The cluster centroid pull also respects the depth mode: vertical
		// → x-only (the depth force owns y); radial → tangential only
		// (the radial component would drag members off their rings; the
		// tangential component still tightens each cluster's angular
		// spread, which is all clustering needs to do there).
		const ringCx = da?.center?.x ?? 0;
		const ringCy = da?.center?.y ?? 0;
		sim.force("clusterPull", (alpha: number) => {
			sumX.fill(0);
			sumY.fill(0);
			cnt.fill(0);
			for (let i = 0; i < nodes.length; i++) {
				const ci = nodeCluster[i]!;
				if (ci < 0) continue;
				const n = nodes[i]!;
				sumX[ci] = sumX[ci]! + (n.x ?? 0);
				sumY[ci] = sumY[ci]! + (n.y ?? 0);
				cnt[ci] = cnt[ci]! + 1;
			}
			for (let i = 0; i < nodes.length; i++) {
				const ci = nodeCluster[i]!;
				if (ci < 0 || (cnt[ci] ?? 0) < 2) continue;
				const n = nodes[i]!;
				const px = n.x ?? 0;
				const py = n.y ?? 0;
				const ux = sumX[ci]! / cnt[ci]! - px;
				const uy = sumY[ci]! / cnt[ci]! - py;
				if (!anchored[i]) {
					n.vx = (n.vx ?? 0) + ux * strength * alpha;
					n.vy = (n.vy ?? 0) + uy * strength * alpha;
				} else if (mode === "vertical") {
					n.vx = (n.vx ?? 0) + ux * strength * alpha;
				} else {
					const rx = px - ringCx;
					const ry = py - ringCy;
					const r = Math.hypot(rx, ry);
					if (r > 1e-9) {
						// Tangential component: u − (u·r̂)r̂
						const dot = (ux * rx + uy * ry) / (r * r);
						n.vx = (n.vx ?? 0) + (ux - dot * rx) * strength * alpha;
						n.vy = (n.vy ?? 0) + (uy - dot * ry) * strength * alpha;
					}
				}
			}
		});
	}

	// Group pull (visual groups of domains): the centroid idea of the cluster pull, gentler, one membership per node.
	const gp = options.groupPull;
	if (gp && gp.strength > 0 && gp.groups.length > 0) {
		const groupIdx = new Map<string, number>();
		gp.groups.forEach((g, i) => {
			for (const id of g.members) groupIdx.set(id, i);
		});
		const nodeGroup = nodes.map((n) => groupIdx.get(n.id) ?? -1);
		const gk = gp.groups.length;
		const gSumX = new Float64Array(gk);
		const gSumY = new Float64Array(gk);
		const gCnt = new Float64Array(gk);
		const gStrength = gp.strength;
		sim.force("groupPull", (alpha: number) => {
			gSumX.fill(0);
			gSumY.fill(0);
			gCnt.fill(0);
			for (let i = 0; i < nodes.length; i++) {
				const gi = nodeGroup[i]!;
				if (gi < 0) continue;
				gSumX[gi] = gSumX[gi]! + (nodes[i]!.x ?? 0);
				gSumY[gi] = gSumY[gi]! + (nodes[i]!.y ?? 0);
				gCnt[gi] = gCnt[gi]! + 1;
			}
			for (let i = 0; i < nodes.length; i++) {
				const gi = nodeGroup[i]!;
				if (gi < 0 || (gCnt[gi] ?? 0) < 2 || (anchored[i] && mode !== "vertical")) continue;
				const n = nodes[i]!;
				n.vx = (n.vx ?? 0) + (gSumX[gi]! / gCnt[gi]! - (n.x ?? 0)) * gStrength * alpha;
				if (!anchored[i]) n.vy = (n.vy ?? 0) + (gSumY[gi]! / gCnt[gi]! - (n.y ?? 0)) * gStrength * alpha;
			}
		});
	}

	// ── Hierarchy-depth anchoring ────────────────────────────────────────
	// The level is GIVEN (the node's hierarchy depth): per-node target
	// scalar, then one O(n) pull pass per tick. Soft knob — high strength
	// approaches pinned rows/rings while low strength leaves organic sag.
	if (da && mode !== "off" && depths && da.strength > 0) {
		const strength = da.strength;
		const spacing = da.spacing;
		const c = da.center ?? { x: 0, y: 0 };
		if (mode === "vertical") {
			const baseY = c.y;
			sim.force("depth", (alpha: number) => {
				for (let i = 0; i < nodes.length; i++) {
					if (!anchored[i]) continue;
					const n = nodes[i]!;
					const targetY = baseY + (depths.get(n.id) ?? 0) * spacing;
					n.vy = (n.vy ?? 0) + (targetY - (n.y ?? 0)) * strength * alpha;
				}
			});
		} else {
			const baseR = da.baseRadius ?? 0;
			const cx0 = c.x;
			const cy0 = c.y;
			sim.force("depth", (alpha: number) => {
				for (let i = 0; i < nodes.length; i++) {
					if (!anchored[i]) continue;
					const n = nodes[i]!;
					const dx = (n.x ?? 0) - cx0;
					const dy = (n.y ?? 0) - cy0;
					// Degenerate direction at the exact ring center: nudge
					// outward on a deterministic axis.
					const r = Math.hypot(dx, dy);
					const ux = r > 1e-9 ? dx / r : 1;
					const uy = r > 1e-9 ? dy / r : 0;
					const target = baseR + (depths.get(n.id) ?? 0) * spacing;
					const mag = (target - r) * strength * alpha;
					n.vx = (n.vx ?? 0) + ux * mag;
					n.vy = (n.vy ?? 0) + uy * mag;
				}
			});
		}
	}
	// Registered LAST so it sees the velocity every other force has added this tick.
	if (options.homeRepel) {
		const h = options.homeRepel;
		sim.force("homeRepel", homeRepelForce(nodes, h.x, h.y, h.radius));
	}
	return sim;
}

export interface IncrementalLayoutOptions {
	/** Manual ticks for the settle (default 300 — d3's anneal to alphaMin). */
	ticks?: number;
	/** Per-tick anchor re-blend (default 0.85; 1 = fully pinned). */
	anchorRetention?: number;
	/** Center-of-mass gravity strength override (tuning/A-B experiments;
	 *  defaults to the internal bootstrap/incremental constants). */
	gravityStrength?: number;
	/** Cluster partition (the active grouping: domains or sections).
	 *  Absent = no cluster pull. */
	clusters?: ReadonlyArray<{ members: ReadonlyArray<string> }>;
	/** Cluster centroid pull strength (default CLUSTER_PULL_STRENGTH). */
	clusterPullStrength?: number;
	/** Visual domain groups (gentle second pull, see SimOptions.groupPull). */
	groups?: ReadonlyArray<{ members: ReadonlyArray<string> }>;
	groupPullStrength?: number;
	/** Hierarchy-depth anchoring (see DepthAnchor). `center` defaults to
	 *  the anchored core's centroid. */
	depthAnchor?: DepthAnchor;
	/** Dependency springs inside a Factory (see SimOptions.depSprings). */
	depSprings?: SimOptions["depSprings"];
	/** Per-link rest lengths (see SimOptions.linkLengths). */
	linkLengths?: SimOptions["linkLengths"];
}

/**
 * One incremental settle. `nodes`/`edges` describe the CURRENT graph;
 * `previous` is the positions ledger (empty on the very first settle —
 * then this degrades to a seeded-scatter bootstrap). Returns positions
 * for EVERY node in `nodes`.
 */
export function incrementalLayout(
	nodes: ReadonlyArray<{ id: string }>,
	edges: ReadonlyArray<LayoutEdge>,
	previous: ReadonlyMap<string, Position>,
	options: IncrementalLayoutOptions = {},
): Map<string, Position> {
	const ticks = options.ticks ?? 300;
	const retention = options.anchorRetention ?? ANCHOR_RETENTION;

	// Anchors: the warm-start set (the previous rest state).
	const anchors = new Map<string, Position>();
	for (const node of nodes) {
		const prev = previous.get(node.id);
		if (prev) anchors.set(node.id, { x: prev.x, y: prev.y });
	}

	// The anchored core's bounding box + centroid, for rim seeds.
	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	let centroidX = 0;
	let centroidY = 0;
	for (const a of anchors.values()) {
		minX = Math.min(minX, a.x);
		maxX = Math.max(maxX, a.x);
		minY = Math.min(minY, a.y);
		maxY = Math.max(maxY, a.y);
		centroidX += a.x;
		centroidY += a.y;
	}
	const hasCore = anchors.size > 0;
	if (hasCore) {
		centroidX /= anchors.size;
		centroidY /= anchors.size;
	}
	// The layout stays anchored to the ORIGIN: the anchors' centroid only
	// feeds the rim radius, never the seed centre, the gravity target or the
	// depth centre. A centroid-following layout inherits each batch's offset
	// and scale and creeps away (a 21k-unit box seen on a real hub). Note the
	// origin seeds and the rim cap stop new drift; they do not heal a layout
	// that already drifted (its stored positions are kept as anchors).
	const ORIGIN = { x: 0, y: 0 };
	const coreRadius = hasCore ? Math.max(maxX - minX, maxY - minY) / 2 : 1;

	// Adjacency for neighbor seeding (undirected: edges include assertions).
	const adjacency = new Map<string, string[]>();
	const linkTo = (a: string, b: string): void => {
		if (a === b) return;
		let list = adjacency.get(a);
		if (!list) adjacency.set(a, (list = []));
		list.push(b);
	};
	for (const e of edges) {
		linkTo(e.from, e.to);
		linkTo(e.to, e.from);
	}

	// The rim radius derives from the CONNECTED core's mean radius — orphans
	// never inflate it (a max-span-based radius feeds back: each batch's
	// rim pushes the next batch's rim farther out, and the layout runs
	// away). 1.7x matches the density the FA2-era settle produced
	// (orphan mean r ~338 vs connected ~194).
	let rimRadius = 0;
	let connectedAnchored = 0;
	for (const [id, a] of anchors) {
		if ((adjacency.get(id)?.length ?? 0) === 0) continue;
		connectedAnchored++;
		rimRadius += Math.hypot(a.x - centroidX, a.y - centroidY);
	}
	if (connectedAnchored > 0) rimRadius = (rimRadius / connectedAnchored) * 1.7;
	else if (hasCore) rimRadius = coreRadius * 1.15; // no connected anchors yet: bbox fallback
	// Absolute cap: at most ~RIM_SPACING world units per sqrt(node), so the rim
	// cannot scale with how far earlier batches already spread.
	rimRadius = Math.min(rimRadius, RIM_SPACING * Math.sqrt(nodes.length) + 100);
	rimRadius += 4;

	// Seed every node.
	const simNodes: LayoutNode[] = nodes.map((node) => {
		const rand = seededRandom(node.id);
		const anchor = anchors.get(node.id);
		let x: number;
		let y: number;
		if (anchor) {
			// Warm start: resume from the previous rest position.
			x = anchor.x;
			y = anchor.y;
		} else {
			// New node: seed near its positioned neighbors (the cluster it
			// arrived with), else on the rim outside the core, else scatter.
			let sx = 0;
			let sy = 0;
			let found = 0;
			for (const nbr of adjacency.get(node.id) ?? []) {
				const na = anchors.get(nbr);
				if (na) {
					sx += na.x;
					sy += na.y;
					found++;
				}
			}
			if (found > 0) {
				x = sx / found + (rand() - 0.5) * 8;
				y = sy / found + (rand() - 0.5) * 8;
			} else if (hasCore) {
				const angle = rand() * Math.PI * 2;
				const radius = rimRadius + rand() * 8;
				x = ORIGIN.x + Math.cos(angle) * radius;
				y = ORIGIN.y + Math.sin(angle) * radius;
				// An orphan's intended rest spot IS the rim seed: anchor it
				// there so gravity cannot sink it into the core. (A later
				// batch linking it to the graph pulls it in naturally —
				// but then it also has a previous position, and its anchor
				// becomes that previous position, exactly like any node.)
				// Only a TRUE orphan: a node with links (its neighbours are new
				// too, e.g. a Factory arriving after the KB) must be free to settle
				// or the 0.85 re-blend pins the whole subtree on the rim.
				// Only a TRUE orphan: a node with links (its neighbours are new
				// too, e.g. a Factory arriving after the KB) must be free to settle,
				// or the 0.85 re-blend pins the whole subtree on the rim.
				if ((adjacency.get(node.id)?.length ?? 0) === 0) anchors.set(node.id, { x, y });
			} else {
				// Bootstrap: the classic seeded scatter.
				x = (rand() - 0.5) * 100;
				y = (rand() - 0.5) * 100;
			}
		}
		// d3 is fine with coincident seeds (no division), but nudge exact
		// overlaps of a brand-new node onto its only neighbor anyway.
		if (x === 0 && y === 0) x = 0.5;
		return { id: node.id, x, y };
	});

	const sim = createGraphSimulation(simNodes, edges, {
		homeRepel: { x: ORIGIN.x, y: ORIGIN.y, radius: HOME_CLEAR_RADIUS },
		depSprings: options.depSprings,
		linkLengths: options.linkLengths,
		gravity: {
			x: ORIGIN.x,
			y: ORIGIN.y,
			strength: options.gravityStrength ?? (hasCore ? INCREMENTAL_GRAVITY : BOOTSTRAP_GRAVITY),
		},
		clusterPull: options.clusters
			? { clusters: options.clusters, strength: options.clusterPullStrength ?? CLUSTER_PULL_STRENGTH }
			: undefined,
		groupPull: options.groups ? { groups: options.groups, strength: options.groupPullStrength ?? GROUP_PULL_STRENGTH } : undefined,
		depthAnchor:
			options.depthAnchor && options.depthAnchor.mode !== "off"
				? { ...options.depthAnchor, center: options.depthAnchor.center ?? ORIGIN }
				: options.depthAnchor,
	});
	const dMode = options.depthAnchor?.mode ?? "off";
	const dCenter = options.depthAnchor?.center ?? ORIGIN;
	const byId = new Map(simNodes.map((n) => [n.id, n]));
	for (let i = 0; i < ticks; i++) {
		sim.tick();
		// Anchor re-blend (position space, alpha-independent — see the
		// ANCHOR_RETENTION note). Pinned nodes (fx/fy) are left to d3.
		// DEPTH-MODE PROJECTION: the re-blend preserves the user's
		// arrangement in the FREE dimension only — x in vertical mode, the
		// angle in radial mode — because the depth force owns the
		// constrained dimension (a node's level/ring is meaning, not
		// memory). Off-mode: full 2D blend as before.
		if (hasCore && retention < 1) {
			for (const [id, a] of anchors) {
				const n = byId.get(id);
				if (!n || n.fx != null || n.fy != null) continue;
				const x = n.x ?? 0;
				const y = n.y ?? 0;
				if (dMode === "vertical") {
					n.x = a.x + (x - a.x) * retention;
				} else if (dMode === "radial") {
					const rx = x - dCenter.x;
					const ry = y - dCenter.y;
					const r = Math.hypot(rx, ry);
					const ax = a.x - dCenter.x;
					const ay = a.y - dCenter.y;
					const ar = Math.hypot(ax, ay);
					if (r > 1e-9 && ar > 1e-9) {
						const theta = Math.atan2(ry, rx);
						const thetaA = Math.atan2(ay, ax);
						const blended = thetaA + Math.atan2(Math.sin(theta - thetaA), Math.cos(theta - thetaA)) * retention;
						n.x = dCenter.x + r * Math.cos(blended);
						n.y = dCenter.y + r * Math.sin(blended);
					}
				} else {
					n.x = a.x + (x - a.x) * retention;
					n.y = a.y + (y - a.y) * retention;
				}
			}
		}
	}

	// The anchor re-blend can drag a node back toward its stored spot, on top of home: one smooth monotone push (no projection).
	settleAroundHome(simNodes, ORIGIN, HOME_CLEAR_RADIUS);
	const out = new Map<string, Position>();
	for (const n of simNodes) out.set(n.id, { x: n.x ?? 0, y: n.y ?? 0 });
	return out;
}
