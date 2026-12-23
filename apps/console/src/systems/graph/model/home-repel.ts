/**
 * Home repeller (work-wolfpack-U6BrVLu): home is a fixed, soft repeller at its draw position, like an immovable node the graph
 * naturally keeps clear of. No hard boundary and no projection: the push on a node falls off smoothly, (1 - d/R)^2, to zero at
 * the soft radius R, so clusters bend and drift rather than being flattened onto a rim. It acts on KB and work nodes only
 * (wolves are overlay badges). Pinned nodes (fx/fy) are left alone. O(n), allocation-free.
 */
import type { LayoutNode } from "./layout.ts";

/** World floor for the soft radius: the home badge plus a margin for labels and edges. */
export const HOME_CLEAR_RADIUS = 110;

/** Home badge radius and the visible gap kept round it, in screen px (the badge is constant-size on screen). */
export const HOME_ICON_PX = 17;
export const HOME_GAP_PX = 65;

/** Load settle: displacement at home's centre as a fraction of R (must stay < 0.5 so the map is monotone). */
const SETTLE_PUSH = 0.35;
/** Live-force strength: velocity added per tick = f * R * alpha * LIVE_STRENGTH. */
const LIVE_STRENGTH = 0.5;

/** Soft radius R at the fit zoom `k` (screen px per world unit): icon + gap, never below the floor. */
export function homeClearRadius(k: number): number {
  return Math.max(HOME_CLEAR_RADIUS, (HOME_ICON_PX + HOME_GAP_PX) / Math.max(k, 1e-6));
}

/** Unit direction away from home and the smooth falloff f in [0,1] for node `i`; null when out of range. */
function push(n: LayoutNode, i: number, cx: number, cy: number, radius: number): { ux: number; uy: number; f: number } | null {
  let dx = (n.x ?? 0) - cx;
  let dy = (n.y ?? 0) - cy;
  let d = Math.hypot(dx, dy);
  if (d >= radius) return null;
  const t = 1 - d / radius;
  if (d < 1e-6) {
    // Exactly on home: spread by index so coincident nodes do not stack.
    dx = Math.cos(i * 2.399963);
    dy = Math.sin(i * 2.399963);
    d = 1;
  }
  return { ux: dx / d, uy: dy / d, f: t * t };
}

/**
 * Gentle load settle: the soft repulsion applied once as a smooth, monotone radial displacement, d' = d + SETTLE_PUSH * R * (1 - d/R)^2.
 * Its slope stays >= 1 - 2 * SETTLE_PUSH = 0.3, so nodes keep their order round home (no folding, no pile-up on a rim) and a cluster
 * is bent a little, not flattened. Nodes beyond R do not move; one at home's centre lands at SETTLE_PUSH * R. Returns whether anything moved.
 */
export function settleAroundHome(nodes: LayoutNode[], home: { x: number; y: number }, radius: number): boolean {
  let moved = false;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.fx != null || n.fy != null) continue;
    const p = push(n, i, home.x, home.y, radius);
    if (!p) continue;
    const s = SETTLE_PUSH * radius * p.f;
    n.x = (n.x ?? 0) + p.ux * s;
    n.y = (n.y ?? 0) + p.uy * s;
    moved = true;
  }
  return moved;
}

/** Live force for the drag sim: the same soft repulsion, scaled by alpha like d3's many-body charge. */
export function homeRepelForce(nodes: LayoutNode[], home: { x: number; y: number; radius: number }): (alpha: number) => void {
  return (alpha: number) => {
    const { x: cx, y: cy, radius } = home; // read each tick: a moved Den moves the repeller
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      if (n.fx != null || n.fy != null) continue;
      const p = push(n, i, cx, cy, radius);
      if (!p) continue;
      const s = p.f * radius * alpha * LIVE_STRENGTH;
      n.vx = (n.vx ?? 0) + p.ux * s;
      n.vy = (n.vy ?? 0) + p.uy * s;
    }
  };
}
