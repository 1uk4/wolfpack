/**
 * The live physics of the graph map: build the d3 simulation on the renderer's own node objects, advance it a frame at a time,
 * settle it and send the rest state once. Plain state plus functions; the renderer owns one `SimState` and passes it in.
 */
import { getFactoryTuning, type FactoryTuning } from "../../model/factory-tuning.ts";
import { createCommitScheduler } from "../../model/commit-scheduler.ts";
import { DEP_SPRING_STRENGTH } from "../../model/dep-palette.ts";
import { applyFactoryTuning, createGraphSimulation, type LayoutSimulation } from "../../model/force-sim.ts";
import type { Position } from "../../model/geometry.ts";
import { GROUP_PULL_STRENGTH, type LayoutEdge, type LayoutNode } from "../../model/layout-constants.ts";
import { routeLineForce } from "../../model/route-layout.ts";
import { DEFAULT_PHYSICS_TUNING, sanitizePhysicsTuning, type PhysicsTuning } from "../../model/settings/tuning.ts";

/** Quiet period after the sim settles before the positions are sent. */
export const COMMIT_DEBOUNCE_MS = 250;
/** Below this alpha the sim is at rest. */
export const SETTLE_ALPHA = 0.005;
/** The alpha a live drag holds the sim at. */
export const DRAG_ALPHA_TARGET = 0.3;
/** Alpha decay of the live sim (the layout's own runs use the slower default). */
const LIVE_ALPHA_DECAY = 0.05;

export type SimNode = LayoutNode;

export interface SimInput {
  /** The renderer's data nodes: the sim moves them in place. */
  nodes: SimNode[];
  /** The links to run on: the hierarchy edges, or the route's link set while a route is straightened. */
  edges: LayoutEdge[];
  linkLengths?: ReadonlyMap<string, number>;
  depSprings?: ReadonlyArray<LayoutEdge>;
  groups?: ReadonlyArray<{ id?: string; members: ReadonlyArray<string> }>;
  clusters?: ReadonlyArray<{ members: ReadonlyArray<string> }>;
  depths?: ReadonlyMap<string, number>;
  /** The home disc to keep clear, if any. */
  home?: { x: number; y: number; radius: number } | null;
  /** The selected route's layout; its weak line force is installed only with it. */
  routeLayout?: { root: string; target: string; steps: ReadonlyArray<ReadonlyArray<string>> } | null;
}

type Timers = Parameters<typeof createCommitScheduler>[2];

export interface SimState {
  sim: LayoutSimulation | null;
  /** The sim ticks every frame while true. */
  active: boolean;
  /** Something moved since the last commit. */
  moved: boolean;
  /** A drag is in progress: the sim is held warm. */
  dragging: boolean;
  /** Bumped whenever node positions change; the caches key on it. */
  geoVersion: number;
  tuning: PhysicsTuning;
  /** Value key of the tuning the sim was built with. */
  physicsKey: string;
  nodes: SimNode[];
  /** The home disc the sim repels from (the same object the force reads: moveHome updates it in place). */
  home: { x: number; y: number; radius: number } | null;
  commit: ReturnType<typeof createCommitScheduler>;
  onCommit: (positions: Record<string, Position>) => void;
}

export function createSimState(opts: { onCommit: (positions: Record<string, Position>) => void; timers?: Timers }): SimState {
  const s: SimState = {
    sim: null,
    active: false,
    moved: false,
    dragging: false,
    geoVersion: 0,
    tuning: DEFAULT_PHYSICS_TUNING,
    physicsKey: JSON.stringify(DEFAULT_PHYSICS_TUNING),
    nodes: [],
    home: null,
    commit: createCommitScheduler(COMMIT_DEBOUNCE_MS, () => commitNow(s), opts.timers),
    onCommit: opts.onCommit,
  };
  return s;
}

/** (Re)build the sim on `input.nodes`: pins ride on the nodes, so they carry over. Starts parked: inactive at the settle alpha. */
export function buildSim(s: SimState, input: SimInput): void {
  s.sim?.stop();
  const { linkDistance, linkStrength, velocityDecay, gravity, clusterPull, depthMode, depthSpacing, depthBaseRadius } = s.tuning;
  const { chargeStrength, depthStrength } = s.tuning;
  s.nodes = input.nodes;
  s.home = input.home ? { ...input.home } : null;
  const springs = input.depSprings ?? [];
  const { depths, linkLengths, clusters, groups, home } = input;
  const anchored = depthMode !== "off" && depths;
  const sim = createGraphSimulation(input.nodes, input.edges, {
    linkDistance,
    linkStrength,
    chargeStrength,
    velocityDecay,
    alphaDecay: LIVE_ALPHA_DECAY,
    // Origin: a bbox-centred pull would keep a drifted layout where it is.
    gravity: { x: 0, y: 0, strength: gravity },
    homeRepel: s.home ?? undefined,
    linkLengths,
    factoryTuning: getFactoryTuning(), // TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
    depSprings: springs.length ? { edges: springs, strength: DEP_SPRING_STRENGTH } : undefined,
    clusterPull: clusters?.length && clusterPull > 0 ? { clusters, strength: clusterPull } : undefined,
    groupPull: groups?.length ? { groups, strength: GROUP_PULL_STRENGTH } : undefined,
    depthAnchor: anchored
      ? { mode: depthMode, strength: depthStrength, spacing: depthSpacing, baseRadius: depthBaseRadius, depths, center: { x: 0, y: 0 } }
      : undefined,
  });
  if (input.routeLayout) sim.force("routeLine", routeLineForce(input.routeLayout));
  sim.alpha(SETTLE_ALPHA);
  if (s.dragging) sim.alphaTarget(DRAG_ALPHA_TARGET);
  s.sim = sim;
  s.active = s.dragging; // a rebuild in the middle of a drag keeps ticking
}

/** Warm the sim up to at least `alpha` and start ticking; a waiting commit is dropped (the layout is about to move again). */
export function reheat(s: SimState, alpha: number): void {
  if (!s.sim) return;
  s.sim.alpha(Math.max(s.sim.alpha(), alpha));
  s.active = true;
  s.moved = true;
  s.commit.cancel();
  s.geoVersion++;
}

/** The Den moved: the repeller follows it, and the sim warms gently so nodes drift off the new spot (and settle back into the old one). */
export const HOME_MOVE_REHEAT_ALPHA = 0.15;
export function moveHome(s: SimState, home: { x: number; y: number; radius: number }): void {
  if (!s.home) return;
  s.home.x = home.x;
  s.home.y = home.y;
  s.home.radius = home.radius;
  reheat(s, HOME_MOVE_REHEAT_ALPHA);
}

/** TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz). Updates the running sim's forces in place, then a gentle local reheat; no rebuild, no position change. */
export const TUNING_REHEAT_ALPHA = 0.15;
export function applyFactoryTuningLive(s: SimState, t: FactoryTuning): void {
  if (!s.sim || !applyFactoryTuning(s.sim, t)) return;
  reheat(s, TUNING_REHEAT_ALPHA);
}

/** A node press became a drag: hold the sim warm until release. */
export function beginDrag(s: SimState): void {
  s.dragging = true;
  s.commit.cancel();
  s.sim?.alphaTarget(DRAG_ALPHA_TARGET);
  s.active = true;
  s.moved = true;
  s.geoVersion++;
}

/** The press ended. After a real drag the alpha target drops to 0 so the sim cools and settles. */
export function endDrag(s: SimState, wasDrag: boolean): void {
  s.dragging = false;
  if (wasDrag) s.sim?.alphaTarget(0);
}

/** One frame of physics: a single tick. At rest (alpha under the floor, no drag) the sim goes inactive and the commit is scheduled. True when it ticked. */
export function advanceSim(s: SimState): boolean {
  if (!s.sim || !s.active) return false;
  s.sim.tick();
  s.geoVersion++;
  if (s.sim.alpha() < SETTLE_ALPHA && !s.dragging) {
    s.active = false;
    s.commit.schedule();
  }
  return true;
}

/** The renderer is going: stop the sim and send a waiting rest state once. */
export function destroySim(s: SimState): void {
  s.sim?.stop();
  s.active = false;
  s.commit.flush();
  s.commit.cancel();
}

/** Send every node's position, once, and only if something moved since the last send. */
export function commitNow(s: SimState): void {
  if (!s.moved) return;
  s.moved = false;
  const out: Record<string, Position> = {};
  for (const n of s.nodes) out[n.id] = { x: n.x ?? 0, y: n.y ?? 0 };
  s.onCommit(out);
}

/**
 * A physics tuning arrived. Compared by value (the settings object is swapped with equal contents on every mount): equal does nothing;
 * a real change rebuilds through `rebuild`, then reheats to alpha 1.
 */
export function applyPhysicsTuning(s: SimState, input: unknown, rebuild: () => void): boolean {
  const next = sanitizePhysicsTuning(input);
  const key = JSON.stringify(next);
  if (key === s.physicsKey) return false;
  s.physicsKey = key;
  s.tuning = next;
  rebuild();
  if (!s.sim) return true;
  s.sim.alpha(1);
  s.active = true;
  s.moved = true;
  s.commit.cancel();
  s.geoVersion++;
  return true;
}
