import { createGraphSimulation, factoryRests, isOverlayNode, type DepthAnchor, type SimOptions } from "./force-sim.ts";
import type { Position } from "./geometry.ts";
import {
  BOOTSTRAP_GRAVITY,
  CLUSTER_PULL_STRENGTH,
  GROUP_PULL_STRENGTH,
  INCREMENTAL_GRAVITY,
  LINK_DISTANCE,
  RIM_SPACING,
  type LayoutEdge,
  type LayoutNode,
} from "./layout-constants.ts";
import { arrangePlanets } from "./planets.ts";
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
  planets?: SimOptions["planets"];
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

function rimSpot(rand: () => number, rim: number): Position {
  const theta = rand() * FULL_TURN;
  const dist = rim + rand() * 8;
  return { x: ORIGIN.x + dist * Math.cos(theta), y: ORIGIN.y + dist * Math.sin(theta) };
}

/** Signed angular difference a - b, wrapped into (-π, π]. */
function shortestArc(a: number, b: number): number {
  const wrapped = (a - b) % FULL_TURN;
  if (wrapped > Math.PI) return wrapped - FULL_TURN;
  if (wrapped <= -Math.PI) return wrapped + FULL_TURN;
  return wrapped;
}

function neighboursOf(edges: ReadonlyArray<LayoutEdge>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const link = (a: string, b: string) => {
    const list = out.get(a);
    if (list) list.push(b);
    else out.set(a, [b]);
  };
  for (const e of edges) {
    link(e.from, e.to);
    link(e.to, e.from);
  }
  return out;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** How much farther out each further newcomer of the same node goes (times the square root of its turn). */
const FAN_GROWTH = 6;

/**
 * Places the nodes `previous` lacks without simulating, each beside the node it hangs from (breadth first, siblings fanned out),
 * unlinked ones on the rim. Null for a new linked group tied to nothing placed, which needs a real layout. Deterministic.
 */
export function seedNewcomers(
  allNodes: ReadonlyArray<{ id: string }>,
  allEdges: ReadonlyArray<LayoutEdge>,
  previous: ReadonlyMap<string, Position>,
  linkLengths?: ReadonlyMap<string, number>,
): Map<string, Position> | null {
  const nodes = allNodes.filter((n) => !isOverlayNode(n.id));
  const neighbours = neighboursOf(allEdges.filter((e) => !isOverlayNode(e.from) && !isOverlayNode(e.to)));
  for (const [id, list] of neighbours) neighbours.set(id, [...new Set(list)]);
  const anchors = new Map<string, Position>();
  for (const { id } of nodes) {
    const saved = previous.get(id);
    if (saved) anchors.set(id, saved);
  }
  const present = new Set(nodes.map((n) => n.id));
  const placed = new Map(anchors);
  const queue = [...anchors.keys()];
  const turns = new Map<string, number>();
  const anchoredAround = (id: string): Position[] => (neighbours.get(id) ?? []).flatMap((other) => anchors.get(other) ?? []);
  const beside = (id: string, from: string): Position => {
    const turn = turns.get(from) ?? 0;
    turns.set(from, turn + 1);
    const own = anchoredAround(id);
    const several = own.length > 1;
    const centre = several ? { x: meanOf(own, (p) => p.x), y: meanOf(own, (p) => p.y) } : placed.get(from)!;
    const behind = anchoredAround(from);
    const dx = behind.length > 0 ? centre.x - meanOf(behind, (p) => p.x) : 0;
    const dy = behind.length > 0 ? centre.y - meanOf(behind, (p) => p.y) : 0;
    const out = dx === 0 && dy === 0 ? seededRandom(from)() * FULL_TURN : Math.atan2(dy, dx);
    const angle = out + turn * GOLDEN_ANGLE;
    const length = several ? 0 : (linkLengths?.get(`${from}|${id}`) ?? linkLengths?.get(`${id}|${from}`) ?? LINK_DISTANCE);
    const radius = length + FAN_GROWTH * Math.sqrt(turn + (several ? 1 : 0));
    return { x: centre.x + radius * Math.cos(angle), y: centre.y + radius * Math.sin(angle) };
  };
  for (let head = 0; head < queue.length; head++) {
    const from = queue[head]!;
    for (const id of neighbours.get(from) ?? []) {
      if (placed.has(id) || !present.has(id)) continue;
      placed.set(id, beside(id, from));
      queue.push(id);
    }
  }
  const rim = anchors.size > 0 ? rimRadiusOf(anchors, neighbours, nodes.length) : 0;
  for (const { id } of nodes) {
    if (placed.has(id)) continue;
    if (neighbours.get(id)?.some((other) => present.has(other))) return null;
    placed.set(id, rimSpot(seededRandom(id), rim));
  }
  return placed;
}

/**
 * Lay out `nodes` around the positions already stored for them. Stored nodes begin at their saved spot and are tugged back toward it
 * a little on every tick. Newcomers start beside their neighbours, otherwise on the rim, otherwise scattered about. The run lasts a
 * fixed tick count. Seeds derive from node ids, so the result is deterministic.
 */
export function incrementalLayout(
  allNodes: ReadonlyArray<{ id: string }>,
  allEdges: ReadonlyArray<LayoutEdge>,
  previous: ReadonlyMap<string, Position>,
  options: IncrementalLayoutOptions = {},
): Map<string, Position> {
  const { ticks = 300, anchorRetention: retention = 0.85 } = options;
  // The Workspace layer (`facs:`, `br:`) floats above the graph: it takes no part in the layout (work-wolfpack-YP16nuz).
  const nodes = allNodes.filter((n) => !isOverlayNode(n.id));
  const edges = allEdges.filter((e) => !isOverlayNode(e.from) && !isOverlayNode(e.to));
  const anchors = new Map<string, Position>();
  nodes.forEach(({ id }) => {
    const saved = previous.get(id);
    if (saved !== undefined) anchors.set(id, { ...saved });
  });
  const hasCore = anchors.size > 0;

  const neighbours = neighboursOf(edges);
  const rim = hasCore ? rimRadiusOf(anchors, neighbours, nodes.length) : 0;

  const factoryRest = factoryRests(nodes, edges);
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
      // A neighbour seeded earlier in this pass counts too (a new Factory child, then its branch nodes beside it).
      const p = anchors.get(id) ?? (hasCore && /^facw:/.test(n.id) ? start.get(id) : undefined);
      return p ? [p] : [];
    });
    let x: number;
    let y: number;
    const side = n.id.startsWith("facw:") ? 1 : 0;
    if (placed.length > 0 && side !== 0) {
      // Work Items starts on a seeded side of its Factory.
      const theta = seededRandom(`fac-axis:${n.id.slice(n.id.indexOf(":") + 1)}`)() * FULL_TURN;
      x = meanOf(placed, (p) => p.x) + side * (factoryRest.get(n.id) ?? 0) * Math.cos(theta);
      y = meanOf(placed, (p) => p.y) + side * (factoryRest.get(n.id) ?? 0) * Math.sin(theta);
    } else if (placed.length > 0) {
      x = meanOf(placed, (p) => p.x) + (rand() - 0.5) * 8;
      y = meanOf(placed, (p) => p.y) + (rand() - 0.5) * 8;
    } else if (hasCore) {
      ({ x, y } = rimSpot(rand, rim));
    } else {
      x = 100 * (rand() - 0.5);
      y = 100 * (rand() - 0.5);
    }
    if (x === 0 && y === 0) x += 0.5;
    start.set(n.id, { x, y });
    // Only an isolated rim node is held at its seed; one with links must be free to move as its neighbours settle.
    if (hasCore && placed.length === 0 && ownLinks.length === 0) anchors.set(n.id, { x, y });
  }

  const bodies: LayoutNode[] = nodes.map((n) => {
    const s = start.get(n.id)!;
    return { id: n.id, x: s.x, y: s.y };
  });
  const levels = options.depthAnchor && { ...options.depthAnchor, center: options.depthAnchor.center ?? ORIGIN };
  const sim = createGraphSimulation(bodies, edges, {
    gravity: { ...ORIGIN, strength: options.gravityStrength ?? (hasCore ? INCREMENTAL_GRAVITY : BOOTSTRAP_GRAVITY) },
    planets: options.planets,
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
  if (options.planets && !hasCore) arrangePlanets(bodies, options.planets);
  const result = new Map<string, Position>();
  for (const n of bodies) result.set(n.id, { x: n.x ?? 0, y: n.y ?? 0 });
  return result;
}
