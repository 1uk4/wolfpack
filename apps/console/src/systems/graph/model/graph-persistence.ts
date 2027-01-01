/**
 * Graph persistence — the pure side: what the console remembers about the
 * KB graph in its OWN stores (the KB is never written).
 *
 *   - positions: nodeId → {x, y}, a plain JSON map in the data dir
 *     (server-side, behind /api/graph/positions). Keyed by the KB graph's
 *     node ids, so a layout survives refetches, layer toggles and restarts.
 *   - camera: {k, x, y} in localStorage (per-device view state).
 */

import type { Position } from "./geometry.ts";
import { isOverlayNode } from "./force-sim.ts";
import { incrementalLayout, seedNewcomers } from "./layout.ts";
import type { Planet } from "./planets.ts";

/** Max |x| or |y| accepted: NaN, Infinity and anything beyond are DROPPED (a runaway body must never be saved or reloaded). */
export const MAX_COORD = 1e5;
/** Upper bound on remembered nodes (a runaway client can't grow the file). */
const MAX_STORED_POSITIONS = 20000;
const MAX_ID_LENGTH = 512;

/** localStorage key of the persisted camera (the renderer's d3 transform). */
export const GRAPH_CAMERA_KEY = "wolfpack.graph.camera.v1";

export type PositionMap = Record<string, Position>;

/** The KB graph's node id shape: `dom:` / `sec:` / `ent:` / `work:` / `den:`
 *  prefixed. Nothing in this namespace can alias a prototype key. */
export const NODE_ID_PATTERN = /^(dom|sec|ent|work|den):.+/;
/** Ids whose positions are remembered: the KB namespace plus Factory nodes (`fac:<domain>`, its children `facw:` and `facs:`) and floating wolves (`home:<wolf>`, `feature:<workId>`). */
const STORABLE_ID_PATTERN = /^(planets\/)?(dom|sec|ent|work|den|fac|facw|facs|br|home|feature):.+/;
const PLANETS_PREFIX = "planets/";

export function layoutPositions(all: ReadonlyMap<string, Position>, planets: boolean): Map<string, Position> {
  const out = new Map<string, Position>();
  for (const [key, p] of all) {
    if (key.startsWith(PLANETS_PREFIX) === planets) out.set(planets ? key.slice(PLANETS_PREFIX.length) : key, p);
  }
  return out;
}

export function storedPositions(positions: PositionMap, planets: boolean): PositionMap {
  return planets ? Object.fromEntries(Object.entries(positions).map(([id, p]) => [PLANETS_PREFIX + id, p])) : { ...positions };
}

function isStorableId(id: string): boolean {
  return id.length <= MAX_ID_LENGTH && STORABLE_ID_PATTERN.test(id);
}

/**
 * Whatever came off disk or the network → a clean position map: string ids in
 * the KB namespace, finite coordinates (within ±MAX_COORD), nothing else.
 * Tolerates the `{ positions: {...} }` envelope. Never throws.
 */
export function sanitizePositions(input: unknown): PositionMap {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return {};
  let raw = input as Record<string, unknown>;
  const inner = raw.positions;
  if (typeof inner === "object" && inner !== null && !Array.isArray(inner)) raw = inner as Record<string, unknown>;
  const out: PositionMap = Object.create(null) as PositionMap;
  let count = 0;
  for (const [id, value] of Object.entries(raw)) {
    if (!isStorableId(id) || typeof value !== "object" || value === null) continue;
    const { x, y } = value as Record<string, unknown>;
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD)
      continue;
    out[id] = { x, y };
    if (++count >= MAX_STORED_POSITIONS) break;
  }
  return { ...out };
}

/**
 * Fold a committed batch into the stored map: incoming positions replace the
 * stored ones per id; ids the batch doesn't mention are KEPT (they belong to
 * layers or domains that are currently hidden). When the merged map would
 * exceed the cap, the oldest stored ids (insertion order) are dropped first.
 */
export function mergePositions(stored: PositionMap, incoming: PositionMap, max = MAX_STORED_POSITIONS): PositionMap {
  const merged = new Map<string, Position>(Object.entries(stored));
  for (const [id, p] of Object.entries(incoming)) {
    merged.delete(id); // re-insert last so recently committed ids are the newest
    merged.set(id, p);
  }
  while (merged.size > max) merged.delete(merged.keys().next().value as string);
  return Object.fromEntries(merged);
}

/** Past this many nodes the synchronous settle is cut to FIRST_SETTLE_TICKS and the result is flagged `capped`: the caller shows it, then lets the live simulation finish it frame by frame and saves only the settled rest state. */
export const LARGE_GRAPH_NODES = 500;
export const FIRST_SETTLE_TICKS = 60;
/** "A few" new nodes: at most one for every this many that already have a place. */
const KNOWN_PER_NEW = 10;

/**
 * Positions for the nodes on screen. Known positions (live or stored) are
 * kept EXACTLY; nodes with none are laid out by the same d3-force engine
 * the live physics runs, warm-started from the known ones (new nodes seed
 * beside their positioned neighbours, the rest on the rim). `added` lists
 * the freshly placed ids — the caller commits them so the layout is
 * remembered. A few new ones in a large graph are only seeded: the live sim does the rest.
 * Deterministic for a given input.
 */
export function resolvePositions(
  nodes: readonly { id: string }[],
  edges: readonly { from: string; to: string }[],
  known: ReadonlyMap<string, Position>,
  opts: {
    clusters?: ReadonlyArray<{ members: ReadonlyArray<string> }>;
    groups?: ReadonlyArray<{ members: ReadonlyArray<string> }>;
    planets?: ReadonlyArray<Planet> | undefined;
    depSprings?: { edges: ReadonlyArray<{ from: string; to: string }> };
    linkLengths?: ReadonlyMap<string, number>;
  } = {},
): { positions: Map<string, Position>; added: string[]; capped: boolean } {
  const positions = new Map<string, Position>();
  const missing: string[] = [];
  for (const n of nodes) {
    const p = known.get(n.id);
    if (p) positions.set(n.id, { x: p.x, y: p.y });
    else if (isOverlayNode(n.id)) positions.set(n.id, { x: 0, y: 0 }); // a placeholder: the Workspace layer places it (floating) and it is saved on a drop, never laid out here
    else missing.push(n.id);
  }
  if (missing.length === 0) return { positions, added: [], capped: false };
  const capped = nodes.length > LARGE_GRAPH_NODES;
  const few = capped && missing.length * KNOWN_PER_NEW <= [...positions.keys()].filter((id) => !isOverlayNode(id)).length;
  const laid =
    (few ? seedNewcomers(nodes, edges, positions, opts.linkLengths) : null) ??
    incrementalLayout(nodes, edges, new Map(positions), {
      ticks: capped ? FIRST_SETTLE_TICKS : undefined,
      clusters: opts.clusters,
      groups: opts.groups,
      planets: opts.planets,
      depSprings: opts.depSprings,
      linkLengths: opts.linkLengths,
    });
  for (const id of missing) positions.set(id, laid.get(id) ?? { x: 0, y: 0 });
  return { positions, added: missing, capped };
}

export interface Camera {
  k: number;
  x: number;
  y: number;
}

/** A stored camera (JSON text or parsed) → a valid camera, else null. */
export function parseCamera(raw: unknown): Camera | null {
  let v = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof v !== "object" || v === null) return null;
  const { k, x, y } = v as Record<string, unknown>;
  if (typeof k !== "number" || !Number.isFinite(k) || k <= 0) return null;
  if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) return null;
  return { k, x, y };
}
