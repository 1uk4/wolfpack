import { forceManyBody, type ForceManyBody } from "d3-force";
import type { GraphGroups } from "./groups.ts";
import type { LayoutEdge, LayoutNode } from "./layout-constants.ts";
import { seededRandom } from "./seeded-random.ts";

export interface Planet {
  members: string[];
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
const APART = 0.3;
const REJOIN_ALPHA = 0.02;
const ATTRACT = 0.08;
const GROUP_ATTRACT = 2;
const HOME = 0.04;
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

const overlaps = (a: Disc, b: Disc) => Math.hypot(b.x - a.x, b.y - a.y) < a.r + b.r;

export function planetsOverlap(planets: ReadonlyArray<Planet>, positions: Points): boolean {
  const discs = planets.flatMap((p) => {
    const points = p.members.flatMap((id) => positions.get(id) ?? []);
    return points.length ? [discOf(points)] : [];
  });
  return discs.some((a, i) => discs.slice(i + 1).some((b) => overlaps(a, b)));
}

export function splitByPlanet(nodes: ReadonlyArray<LayoutNode>, planets: ReadonlyArray<Planet>) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const bodies = planets.map((p) => ({ ...p, nodes: p.members.flatMap((id) => byId.get(id) ?? []) })).filter((p) => p.nodes.length > 0);
  const owned = new Set(bodies.flatMap((p) => p.nodes));
  return { bodies, loose: nodes.filter((n) => !owned.has(n)) };
}

export function planetCharge(split: ReturnType<typeof splitByPlanet>, strength: number): (alpha: number) => void {
  const random = seededRandom("planet-charge");
  const charges: ForceManyBody<LayoutNode>[] = [...split.bodies.map((p) => p.nodes), split.loose].map((set) => {
    const charge = forceManyBody<LayoutNode>().strength(strength);
    charge.initialize?.(set, random);
    return charge;
  });
  return (alpha) => charges.forEach((charge) => charge(alpha));
}

export function arrangePlanets(nodes: ReadonlyArray<LayoutNode>, planets: ReadonlyArray<Planet>): void {
  const all = splitByPlanet(nodes, planets).bodies.map((p) => ({ ...p, disc: discOf(p.nodes) }));
  const hub = all.reduce<(typeof all)[number] | undefined>((best, p) => (best && best.weight >= p.weight ? best : p), undefined);
  if (!hub) return;
  const ring = all.filter((p) => p !== hub).sort((a, b) => (a.group ?? "").localeCompare(b.group ?? ""));
  const reach = (p: (typeof all)[number]) => hub.disc.r + p.disc.r + GAP;
  const beside = ring.map((p, i) => {
    const prev = ring[i - 1];
    return prev && p.group !== undefined && prev.group === p.group ? (2 * (prev.disc.r + p.disc.r + GROUP_GAP)) / (reach(prev) + reach(p)) : undefined;
  });
  const fixed = beside.reduce<number>((sum, a) => sum + (a ?? 0), 0);
  const step = (2 * Math.PI - fixed) / Math.max(1, beside.filter((a) => a === undefined).length);
  const placed: Disc[] = [hub.disc];
  let angle = 0;
  ring.forEach((p, i) => {
    if (i > 0) angle += beside[i] ?? step;
    let dist = reach(p);
    const at = () => ({ x: hub.disc.x + dist * Math.cos(angle), y: hub.disc.y + dist * Math.sin(angle), r: p.disc.r });
    while (placed.some((d) => overlaps(d, at()))) dist += GAP / 2;
    const to = at();
    placed.push(to);
    for (const n of p.nodes) {
      n.x = (n.x ?? 0) + to.x - p.disc.x;
      n.y = (n.y ?? 0) + to.y - p.disc.y;
    }
  });
}

/** Holds each planet together and moves whole planets. A dragged node counts towards no disc until it is back. */
export function planetForce(split: ReturnType<typeof splitByPlanet>, pull: number): (alpha: number) => void {
  const { bodies, loose } = split;
  const heaviest = Math.max(1, ...bodies.map((p) => p.weight));
  const hub = bodies.findIndex((p) => p.weight === heaviest);
  const away = new Set<LayoutNode>();
  return (alpha) => {
    const start = bodies.map((p) => {
      for (const n of p.nodes) if (n.fx != null) away.add(n);
      const home = p.nodes.filter((n) => !away.has(n));
      const disc = discOf(home.length ? home : p.nodes);
      for (const n of p.nodes) {
        if (n.fx == null && (alpha < REJOIN_ALPHA || Math.hypot((n.x ?? 0) - disc.x, (n.y ?? 0) - disc.y) <= disc.r)) away.delete(n);
        n.vx = (n.vx ?? 0) + (disc.x - (n.x ?? 0)) * pull * alpha;
        n.vy = (n.vy ?? 0) + (disc.y - (n.y ?? 0)) * pull * alpha;
      }
      // Approximated charge would let an untouched planet creep: only the rules below may move it.
      if (home.length === p.nodes.length) {
        const vx = home.reduce((sum, n) => sum + (n.vx ?? 0), 0) / home.length;
        const vy = home.reduce((sum, n) => sum + (n.vy ?? 0), 0) / home.length;
        for (const n of home) {
          n.vx = (n.vx ?? 0) - vx;
          n.vy = (n.vy ?? 0) - vy;
        }
      }
      return disc;
    });
    const discs = start.map((d) => ({ ...d }));
    const centre = discs[hub];
    if (centre) {
      centre.x -= centre.x * HOME;
      centre.y -= centre.y * HOME;
    }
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
        // Light planets do not attract each other, or they would all gather on one side of the heaviest.
        const attract = together || i === hub || j === hub;
        const rate = ATTRACT * (together ? GROUP_ATTRACT : 1) * (0.25 + Math.sqrt(p.weight * q.weight) / heaviest);
        const step = slack < 0 ? slack * APART : attract ? slack * Math.min(APART, rate) : 0;
        const share = slack > 0 && (i === hub || j === hub) ? (i === hub ? 0 : 1) : q.weight / (p.weight + q.weight);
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
