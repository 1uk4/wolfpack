/**
 * FLOATING WOLVES (pure; work-wolfpack-tsASHFR): a wolf is not fixed. Everything it is connected to pulls it with a weight per link
 * (the Den, its feature wolves, its sub-agents, the graph nodes it recently touched) and it settles toward the weighted middle of those
 * pulls on a critically damped spring, so it glides and never jitters. A grabbed wolf is pinned to the pointer; on release the forces
 * resume from where it was dropped. Saved positions use stable ids (`home:<wolf>`, `feature:<workId>`).
 */
export interface Pt {
  x: number;
  y: number;
}
export interface Pull extends Pt {
  w: number;
}
/** A floating body: position, velocity (world per second) and whether the pointer holds it. */
export interface FloatBody {
  x: number;
  y: number;
  vx: number;
  vy: number;
  pinned: boolean;
}

export const newFloatBody = (x: number, y: number): FloatBody => ({ x, y, vx: 0, vy: 0, pinned: false });

/** The weighted middle of the pulls; `fallback` when nothing pulls. */
export function balancePoint(pulls: readonly Pull[], fallback: Pt): Pt {
  let sx = 0;
  let sy = 0;
  let sw = 0;
  for (const p of pulls) {
    if (!(p.w > 0)) continue;
    sx += p.x * p.w;
    sy += p.y * p.w;
    sw += p.w;
  }
  return sw > 0 ? { x: sx / sw, y: sy / sw } : { x: fallback.x, y: fallback.y };
}

/** A recent connection's weight: full when new, fading linearly to nothing over `fadeSec` (the trail time). */
export function pullWeight(base: number, ageSec: number, fadeSec: number): number {
  if (!(fadeSec > 0)) return 0;
  return base * Math.min(1, Math.max(0, 1 - ageSec / fadeSec));
}

/** One frame toward `goal` on a critically damped spring (rate `omega`, 1/s). Pinned bodies stay put; reduced motion snaps. */
export function floatStep(b: FloatBody, goal: Pt, dt: number, omega: number, reduced: boolean): void {
  if (b.pinned) return;
  if (reduced) {
    b.x = goal.x;
    b.y = goal.y;
    b.vx = 0;
    b.vy = 0;
    return;
  }
  const d = Math.min(Math.max(dt, 0), 0.1);
  b.vx += (omega * omega * (goal.x - b.x) - 2 * omega * b.vx) * d;
  b.vy += (omega * omega * (goal.y - b.y) - 2 * omega * b.vy) * d;
  b.x += b.vx * d;
  b.y += b.vy * d;
}

/** The pointer lets go: the body floats on from where it was dropped. */
export function releaseDrag(b: FloatBody): void {
  b.pinned = false;
  b.vx = 0;
  b.vy = 0;
}

/** `p` pushed out radially to at least `minDist` from `c` (a point on `c` goes out to the right). */
export function keepClear(p: Pt, c: Pt, minDist: number): Pt {
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  const d = Math.hypot(dx, dy);
  if (d >= minDist) return { x: p.x, y: p.y };
  if (d < 1e-6) return { x: c.x + minDist, y: c.y };
  return { x: c.x + (dx / d) * minDist, y: c.y + (dy / d) * minDist };
}

/** Pairs closer than `minDist` are pushed apart evenly (in place). */
export function keepApart(pts: Pt[], minDist: number): void {
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const a = pts[i]!;
      const b = pts[j]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d >= minDist) continue;
      const ux = d < 1e-6 ? 1 : dx / d;
      const uy = d < 1e-6 ? 0 : dy / d;
      const push = (minDist - d) / 2;
      a.x -= ux * push;
      a.y -= uy * push;
      b.x += ux * push;
      b.y += uy * push;
    }
  }
}

/** Saved-position ids: the home wolf by name, a feature wolf by its work id. */
export const wolfSaveId = (wolf: string): string => `home:${wolf}`;
export const featureSaveId = (workId: string): string => `feature:${workId}`;

/** A wolf's rest point for the pull-less case: its slot on the home ring, or (Home off) its last ring slot, so it stays on screen near where it was. */
export function restPoint(home: boolean, ringSlot: Pt, anchor: Pt): Pt {
  return home ? ringSlot : anchor;
}

/** The layout centre: the owner's den pin only counts while Home is shown. */
export function layoutCentre(home: boolean, pin: Pt | null, good: Pt): Pt {
  return home && pin ? pin : good;
}
