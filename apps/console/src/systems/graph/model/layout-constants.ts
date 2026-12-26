import { HOME_CLEAR_RADIUS } from "./home-repel.ts";

export { HOME_CLEAR_RADIUS };

/** A node the simulation moves in place (d3-force reads and writes these fields). */
export interface LayoutNode {
  id: string;
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  fx?: number | null;
  fy?: number | null;
}

/** An edge between two node ids; direction only matters for the per-link rest lengths (`from|to`). */
export interface LayoutEdge {
  from: string;
  to: string;
}

/** How hierarchy depth is expressed spatially (domain 0 → section 1 → entry 2 → work 3 → den topic 4; the KB graph supplies each node's depth).
 *  `vertical`: levels are horizontal rows, domains on top, deeper kinds below.
 *  `radial`: levels are concentric rings, domains at the center.
 *  `off`: the free layout (the default). */
export type DepthAnchorMode = "off" | "vertical" | "radial";

export const CHARGE_STRENGTH = -240;
export const LINK_DISTANCE = 40;
export const LINK_STRENGTH = 1;
/** Gravity on a layout that has stored positions (the incremental settle). */
export const INCREMENTAL_GRAVITY = 0.12;
/** Gravity when laying out from nothing. */
export const BOOTSTRAP_GRAVITY = 0.2;
export const CLUSTER_PULL_STRENGTH = 0.15;
/** Default group pull: a fifth of the cluster pull, enough to keep a group's domains neighbours without squeezing them. */
export const GROUP_PULL_STRENGTH = 0.03;
export const ALPHA_DECAY = 0.0228;
export const VELOCITY_DECAY = 0.4;
export const DEFAULT_DEPTH_BASE_RADIUS = 220;

/** Units per sqrt(node) that cap the rim radius (healthy layouts run ~22; 30 leaves headroom). */
export const RIM_SPACING = 30;

/** Work-hierarchy link rest length (parent → child work node):
 *  base + k·sqrt(descendants of the child), capped. Leaves (tasks) get
 *  `base`; a feature with 11 tasks ≈ 86; the cap keeps huge subtrees sane. */
export const WORK_LINK = { base: 40, k: 14, cap: 160 } as const;
export function subtreeLinkLength(descendants: number, c: { base: number; k: number; cap: number } = WORK_LINK): number {
  return Math.min(c.cap, c.base + c.k * Math.sqrt(Math.max(0, descendants)));
}
