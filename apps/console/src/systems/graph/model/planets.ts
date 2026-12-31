import { forceManyBody, type ForceManyBody } from "d3-force";
import type { GraphGroups } from "./groups.ts";
import type { LayoutEdge, LayoutNode } from "./layout-constants.ts";
import { seededRandom } from "./seeded-random.ts";

export interface Planet {
  members: string[];
  /** 1 or more: the domain's knowledge entries. */
  weight: number;
  group?: string | undefined;
}

type Points = ReadonlyMap<string, { x: number; y: number }>;
interface Disc {
  x: number;
  y: number;
  r: number;
}

const RIM = 20;
const GAP = 60;
const GROUP_GAP = 16;
/** Share of an overlap closed per tick; not scaled by alpha, so planets at rest never overlap. */
const APART = 0.3;
const ATTRACT = 0.05;
const GROUP_ATTRACT = 4;
const CENTRE = 0.03;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export function planetsOf(
  nodes: ReadonlyArray<{ id: string; kind: string; domain?: string | null }>,
  drawn: ReadonlyArray<{ id: string }>,
  edges: ReadonlyArray<LayoutEdge>,
  groups?: GraphGroups,
): Planet[] {
  const domainOf = new Map<string, string>();
  const entries = new Map<string, number>();
  for (const n of nodes) {
    if (!n.domain) continue;
    domainOf.set(n.id, n.domain);
    if (n.kind === "entry") entries.set(n.domain, (entries.get(n.domain) ?? 0) + 1);
  }
  const kids = new Map<string, string[]>();
  for (const e of edges) (kids.get(e.from) ?? kids.set(e.from, []).get(e.from)!).push(e.to);
  const queue = [...domainOf.keys()];
  for (const id of queue) {
    for (const child of kids.get(id) ?? []) {
      if (domainOf.has(child)) continue;
      domainOf.set(child, domainOf.get(id)!);
      queue.push(child);
    }
  }
  const members = new Map<string, string[]>();
  for (const { id } of drawn) {
    const d = domainOf.get(id);
    if (d) (members.get(d) ?? members.set(d, []).get(d)!).push(id);
  }
  return [...members]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([domain, ids]) => ({
      members: ids,
      weight: Math.max(1, entries.get(domain) ?? 0),
      group: groups?.groups.find((g) => g.domains.includes(domain))?.id,
    }));
}

function discOf(points: ReadonlyArray<{ x?: number | undefined; y?: number | undefined }>): Disc {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x ?? 0;
    y += p.y ?? 0;
  }
  x /= points.length;
  y /= points.length;
  let r = 0;
  for (const p of points) r = Math.max(r, Math.hypot((p.x ?? 0) - x, (p.y ?? 0) - y));
  return { x, y, r: r + RIM };
}

export function planetsOverlap(planets: ReadonlyArray<Planet>, positions: Points): boolean {
  const discs = planets.flatMap((p) => {
    const points = p.members.flatMap((id) => positions.get(id) ?? []);
    return points.length ? [discOf(points)] : [];
  });
  return discs.some((a, i) => discs.slice(i + 1).some((b) => Math.hypot(b.x - a.x, b.y - a.y) < a.r + b.r));
}

/** Members of each planet among the simulation's nodes, and the nodes in none. */
export function splitByPlanet(nodes: ReadonlyArray<LayoutNode>, planets: ReadonlyArray<Planet>) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const bodies = planets.map((p) => ({ ...p, nodes: p.members.flatMap((id) => byId.get(id) ?? []) })).filter((p) => p.nodes.length > 0);
  const owned = new Set(bodies.flatMap((p) => p.nodes));
  return { bodies, loose: nodes.filter((n) => !owned.has(n)) };
}

/** Charge only among the nodes of one planet (and among the loose ones), so no domain bends another's tree. */
export function planetCharge(split: ReturnType<typeof splitByPlanet>, strength: number): (alpha: number) => void {
  const random = seededRandom("planet-charge");
  const charges: ForceManyBody<LayoutNode>[] = [...split.bodies.map((p) => p.nodes), split.loose].map((set) => {
    const charge = forceManyBody<LayoutNode>().strength(strength);
    charge.initialize?.(set, random);
    return charge;
  });
  return (alpha) => charges.forEach((charge) => charge(alpha));
}

/** Moves whole planets: heavier ones attract more and give way less, all drift to the origin, and discs are held apart. */
export function planetForce(split: ReturnType<typeof splitByPlanet>): (alpha: number) => void {
  const { bodies, loose } = split;
  const heaviest = Math.max(1, ...bodies.map((p) => p.weight));
  return (alpha) => {
    const start = bodies.map((p) => discOf(p.nodes));
    const discs = start.map((d) => ({ ...d }));
    discs.forEach((d, i) => {
      const pull = CENTRE * alpha * (0.2 + bodies[i]!.weight / heaviest);
      d.x -= d.x * pull;
      d.y -= d.y * pull;
    });
    for (let i = 0; i < discs.length; i++) {
      for (let j = i + 1; j < discs.length; j++) {
        const a = discs[i]!;
        const b = discs[j]!;
        const p = bodies[i]!;
        const q = bodies[j]!;
        const together = p.group !== undefined && p.group === q.group;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        if (dist < 1e-6) {
          dx = Math.cos(j * GOLDEN_ANGLE);
          dy = Math.sin(j * GOLDEN_ANGLE);
          dist = 1;
        }
        const slack = dist - a.r - b.r - (together ? GROUP_GAP : GAP);
        const pull = ATTRACT * alpha * (together ? GROUP_ATTRACT : 1) * (0.25 + Math.sqrt(p.weight * q.weight) / heaviest);
        const step = slack < 0 ? slack * APART : slack * Math.min(APART, pull);
        const share = q.weight / (p.weight + q.weight);
        a.x += (dx / dist) * step * share;
        a.y += (dy / dist) * step * share;
        b.x -= (dx / dist) * step * (1 - share);
        b.y -= (dy / dist) * step * (1 - share);
      }
    }
    discs.forEach((d, i) => {
      for (const n of bodies[i]!.nodes) {
        n.x = (n.x ?? 0) + d.x - start[i]!.x;
        n.y = (n.y ?? 0) + d.y - start[i]!.y;
      }
    });
    for (const n of loose) {
      for (const d of discs) {
        const dx = (n.x ?? 0) - d.x;
        const dy = (n.y ?? 0) - d.y;
        const dist = Math.hypot(dx, dy);
        if (dist >= d.r || dist === 0) continue;
        const push = ((d.r - dist) / dist) * APART;
        n.x = (n.x ?? 0) + dx * push;
        n.y = (n.y ?? 0) + dy * push;
      }
    }
  };
}
