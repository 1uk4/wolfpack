import { forceLink, forceManyBody, forceSimulation, type Simulation, type SimulationLinkDatum } from "d3-force";
import { DEP_SPRING_STRENGTH } from "./dep-palette.ts";
import type { FactoryTuning } from "./factory-tuning.ts";
import { homeRepelForce } from "./home-repel.ts";
import {
  ALPHA_DECAY,
  CHARGE_STRENGTH,
  DEFAULT_DEPTH_BASE_RADIUS,
  LINK_DISTANCE,
  subtreeLinkLength,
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

/** Descendant count under every node (edges read from → to, cycle-safe): the weight of a subtree. */
function descendantCounts(edges: ReadonlyArray<LayoutEdge>): (id: string) => number {
  const kids = new Map<string, string[]>();
  for (const e of edges) (kids.get(e.from) ?? kids.set(e.from, []).get(e.from)!).push(e.to);
  const memo = new Map<string, number>();
  const count = (id: string, seen: Set<string>): number => {
    const hit = memo.get(id);
    if (hit !== undefined) return hit;
    if (seen.has(id)) return 0;
    seen.add(id);
    let n = 0;
    for (const c of kids.get(id) ?? []) n += 1 + count(c, seen);
    seen.delete(id);
    memo.set(id, n);
    return n;
  };
  return (id) => count(id, new Set());
}

/** Rest length of the Factory's link to Work Items (`facw:` id): the same subtree-weight rule as a work or KB link (subtreeLinkLength). No constant distance. */
export function factoryRests(nodes: ReadonlyArray<{ id: string }>, edges: ReadonlyArray<LayoutEdge>): Map<string, number> {
  const count = descendantCounts(edges);
  const out = new Map<string, number>();
  for (const n of nodes) if (n.id.startsWith("facw:")) out.set(n.id, subtreeLinkLength(count(n.id)));
  return out;
}
/** The Workspace layer (`facs:` node and its `br:` branch tree) floats above the graph and is never part of a simulation (work-wolfpack-YP16nuz). */
export const isOverlayNode = (id: string): boolean => id.startsWith("facs:") || id.startsWith("br:");

/** The Factory's Work Items link (fac→facw): its rest length comes from the child's subtree weight; its strength is the full base strength (work items pull fully to their Factory).
 *  The domain → Factory link is not one: it weighs the same as a first-level section's link (owner, work-wolfpack-31ef7Ct). */
const isHubLink = (a: string, b: string): boolean => {
  const kind = (id: string) => id.slice(0, id.indexOf(":") + 1);
  return [kind(a), kind(b)].sort().join() === "fac:,facw:";
};

const isWorkTreeLink = (a: string, b: string): boolean => [a, b].every((id) => id.startsWith("facw:") || id.startsWith("work:"));

const isDomainFactoryLink = (a: string, b: string): boolean => [a.slice(0, a.indexOf(":") + 1), b.slice(0, b.indexOf(":") + 1)].sort().join() === "dom:,fac:";

/** How hard the Domain → Factory → Work Items path is held to its length and line (share of the gap closed per tick). */
const FACTORY_PATH_PULL = 0.3;

export interface SimOptions {
  // TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
  factoryTuning?: FactoryTuning;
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
export function createGraphSimulation(allNodes: LayoutNode[], edges: ReadonlyArray<LayoutEdge>, options: SimOptions = {}): LayoutSimulation {
  const baseLength = options.linkDistance ?? LINK_DISTANCE;
  const nodes = allNodes.filter((n) => !isOverlayNode(n.id)); // the Workspace layer neither pushes nor pulls anything here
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

  const hubRests = factoryRests(nodes, usable);
  // TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
  const ft: FactoryTuning | undefined = options.factoryTuning ? { ...options.factoryTuning } : undefined; // mutable: applyFactoryTuning rewrites it in place
  // The path Domain → Factory → Work Items is as long as one first-level section's link from its domain (the plain rest a section link gets), split evenly.
  const sectionRest = (a: string, b: string): number => perLink?.get(a + "|" + b) ?? baseLength;
  const pathHalf = (domain: string, section: string): number => sectionRest(domain, section) / 2;
  const restOf = (child: string): number => pathHalf("dom:", "sec:") * (ft ? ft.workLen : 1);
  const sim = forceSimulation<LayoutNode>(nodes)
    .alphaDecay(options.alphaDecay ?? ALPHA_DECAY)
    .velocityDecay(options.velocityDecay ?? VELOCITY_DECAY)
    .stop();
  const linkForce = forceLink<LayoutNode, SimLink>(linkData).id((n) => n.id);
  linkForce.distance((l) => {
    const [a, b] = [endId(l.source), endId(l.target)];
    if (isHubLink(a, b)) return restOf(a.startsWith("fac:") ? b : a);
    if (isDomainFactoryLink(a, b)) return pathHalf(a.startsWith("dom:") ? a : b, "sec:");
    return perLink?.get(a + "|" + b) ?? baseLength;
  });
  linkForce.strength((l) => {
    const [a, b] = [endId(l.source), endId(l.target)];
    // Work items pull fully to their Factory: extra edges on an item must not weaken the tree link that holds it there.
    if (isHubLink(a, b) || isWorkTreeLink(a, b)) return baseStrength;
    const lowest = Math.min(degrees.get(endId(l.source)) ?? 1, degrees.get(endId(l.target)) ?? 1);
    return baseStrength / (lowest < 1 ? 1 : lowest);
  });
  sim.force("link", linkForce);
  const baseCharge = options.chargeStrength ?? CHARGE_STRENGTH;
  // TEMP factory tuning: the Factory's charge scales with its weight over the median first-level section (default: the same as a section).
  const chargeOf = (n: LayoutNode): number => (ft ? baseCharge * (n.id.startsWith("fac:") ? ft.charge * ft.weight : 1) : baseCharge);
  const chargeForce = forceManyBody<LayoutNode>().strength(chargeOf);
  sim.force("charge", chargeForce);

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
    // A heavy subtree must not drag its root off its ring: the Work Items node is pulled back in harder the heavier its subtree weighs (its rest length over a plain link's, to the power 1.75), only when it has strayed outside its ring.
    const hold = nodes.map((n) => (n.id.startsWith("facw:") ? Math.max(1, ((hubRests.get(n.id) ?? baseLength) / baseLength) ** 1.75) : 1));
    sim.force("depthAnchor", (alpha: number) => {
      nodes.forEach((n, i) => {
        if (!leveled[i]) return;
        const gain = anchor.strength * alpha;
        const level = anchor.depths.get(n.id) ?? 0;
        const target = level * anchor.spacing;
        if (mode === "vertical") return kick(n, 0, (origin.y + target - (n.y ?? 0)) * gain);
        const ox = (n.x ?? 0) - origin.x;
        const oy = (n.y ?? 0) - origin.y;
        const dist = Math.hypot(ox, oy);
        // A node sitting exactly on the centre has no direction, so it is pushed along +x.
        const [dirX, dirY] = dist === 0 ? [1, 0] : [ox / dist, oy / dist];
        const gap = ringBase + target - dist;
        const push = gap * gain * (gap < 0 ? hold[i]! : 1);
        kick(n, dirX! * push, dirY! * push);
      });
    });
  }

  // The path Domain → Factory → Work Items is as long as one first-level section's distance from its domain (the median over that domain's
  // sections as they sit now, so it follows the weights: no constant), split evenly (the Work Items half times the tuning's workLen), and runs straight out.
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const paths: Array<{ dom: LayoutNode; fac: LayoutNode; work: LayoutNode; sections: LayoutNode[] }> = [];
  for (const e of usable) {
    if (!e.from.startsWith("dom:") || !e.to.startsWith("fac:")) continue;
    const dom = byId.get(e.from);
    const fac = byId.get(e.to);
    const work = byId.get(`facw:${e.to.slice(4)}`);
    if (!dom || !fac || !work) continue;
    paths.push({ dom, fac, work, sections: usable.filter((l) => l.from === e.from && l.to.startsWith("sec:")).flatMap((l) => byId.get(l.to) ?? []) });
  }
  if (paths.length > 0) {
    sim.force("factoryPath", () => {
      const gain = FACTORY_PATH_PULL;
      for (const { dom, fac, work, sections } of paths) {
        if (sections.length === 0) continue;
        const dists = sections.map((n) => Math.hypot((n.x ?? 0) - (dom.x ?? 0), (n.y ?? 0) - (dom.y ?? 0))).sort((a, b) => a - b);
        const half = dists[Math.floor(dists.length / 2)]! / 2;
        const dx = (work.x ?? 0) - (dom.x ?? 0);
        const dy = (work.y ?? 0) - (dom.y ?? 0);
        const len = Math.hypot(dx, dy) || 1e-6;
        const [ux, uy] = [dx / len, dy / len];
        const reach = half * (1 + (ft ? ft.workLen : 1));
        // A positional blend (a share of the gap per tick), so no other force of the tick can hold the path out of shape.
        work.x = (work.x ?? 0) + ((dom.x ?? 0) + ux * reach - (work.x ?? 0)) * gain;
        work.y = (work.y ?? 0) + ((dom.y ?? 0) + uy * reach - (work.y ?? 0)) * gain;
        fac.x = (fac.x ?? 0) + ((dom.x ?? 0) + ux * half - (fac.x ?? 0)) * gain;
        fac.y = (fac.y ?? 0) + ((dom.y ?? 0) + uy * half - (fac.y ?? 0)) * gain;
      }
    });
  }

  // No separate tether: the Factory's links are full-strength springs (see the link force), never a hard cap.

  // Added last so it acts on the velocities every other force produced in this tick.
  const home = options.homeRepel;
  if (home) sim.force("homeRepel", homeRepelForce(nodes, home));
  if (ft) {
    tuningHooks.set(sim, (t) => {
      Object.assign(ft, t);
      linkForce.distance(linkForce.distance()); // re-read every rest length
      chargeForce.strength(chargeOf); // re-read every charge
    });
  }
  return sim;
}

// TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
const tuningHooks = new WeakMap<LayoutSimulation, (t: FactoryTuning) => void>();
/** Rewrites a running sim's Factory force parameters in place (no rebuild, no position change). False when the sim was built without tuning. */
export function applyFactoryTuning(sim: LayoutSimulation, t: FactoryTuning): boolean {
  const hook = tuningHooks.get(sim);
  hook?.(t);
  return !!hook;
}
