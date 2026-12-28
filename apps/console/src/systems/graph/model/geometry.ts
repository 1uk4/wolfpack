/** A point in the plane: world units for node positions, CSS pixels for screen positions. */
export interface Point {
  x: number;
  y: number;
}

/** A node's stored world position. */
export type Position = Point;

/** A screen-space point (pointer events, overlay positions). */
export type Pt = Point;

/** An axis-aligned world box. */
export interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** screen = world * k + (x, y). */
export interface CameraTransform {
  k: number;
  x: number;
  y: number;
}

/** Coordinates beyond this are a runaway body, not part of the picture. */
const SANE_COORD = 1e5;

const median = (v: number[]): number => {
  const a = [...v].sort((x, y) => x - y);
  return a[a.length >> 1]!;
};

/**
 * The box of the finite, sane points (null when none). One body that flew off (a sim blow-up) must not shrink the framing or drag the layout centre
 * centre: with 8+ points, anything farther from the median point than 20x the median distance (at least 2000) is left out.
 */
export function boundsOf(pts: readonly Point[]): Bounds | null {
  const ok = pts.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) <= SANE_COORD && Math.abs(p.y) <= SANE_COORD);
  let keep = ok;
  if (ok.length >= 8) {
    const mx = median(ok.map((p) => p.x));
    const my = median(ok.map((p) => p.y));
    const d = ok.map((p) => Math.hypot(p.x - mx, p.y - my));
    const limit = Math.max(2000, 20 * median(d));
    keep = ok.filter((_, i) => d[i]! <= limit);
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of keep) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return minX === Infinity ? null : { minX, maxX, minY, maxY };
}

const FIT_MARGIN = 80;

/** The transform that fits `bbox` into a w×h viewport with a margin (80 px by default), centred. */
export function fitTransform(bbox: Bounds, w: number, h: number, margin: number = FIT_MARGIN): CameraTransform {
  const spanX = Math.max(bbox.maxX - bbox.minX, 1e-6);
  const spanY = Math.max(bbox.maxY - bbox.minY, 1e-6);
  const k = Math.min((w - margin) / spanX, (h - margin) / spanY);
  const midX = bbox.minX + spanX / 2;
  const midY = bbox.minY + spanY / 2;
  return { k, x: w / 2 - midX * k, y: h / 2 - midY * k };
}

/** The segment a—b trimmed to clear both node discs; null when the endpoints coincide or the discs touch. */
export function edgeGeometry(a: Pt, b: Pt, fromRadius: number, toRadius: number): { from: Pt; to: Pt } | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0 || len <= fromRadius + toRadius) return null;
  const ux = dx / len;
  const uy = dy / len;
  return {
    from: { x: a.x + ux * fromRadius, y: a.y + uy * fromRadius },
    to: { x: b.x - ux * toRadius, y: b.y - uy * toRadius },
  };
}

/** The node whose disc edge is nearest the point, under `maxDist`; a tie goes to the first. Linear scan. */
export function pickNearest<T extends { id: string; x: number; y: number; r?: number }>(
  nodes: readonly T[],
  px: number,
  py: number,
  maxDist: number,
): T | null {
  let hit: T | null = null;
  let bestScore = maxDist;
  for (const n of nodes) {
    const score = Math.max(Math.hypot(n.x - px, n.y - py) - (n.r ?? 0), 0);
    if (score < bestScore) {
      bestScore = score;
      hit = n;
    }
  }
  return hit;
}

/** "#rrggbb" and an alpha as an rgba() string; an unreadable colour becomes grey. */
export function rgbaFromHex(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  const [r, g, b] = m ? [m[1]!, m[2]!, m[3]!].map((c) => parseInt(c, 16)) : [136, 136, 136];
  return `rgba(${r},${g},${b},${alpha})`;
}

/**
 * Does a camera (screen = world * k + translate) show the world bbox in a
 * w×h viewport? A stored camera that doesn't (the layout moved, or it was
 * saved against a drifted one) leaves a blank graph, so the caller re-fits
 * instead of trusting it. A sliver at the edge doesn't count: the viewport
 * centre must lie in the padded bbox, or the overlap must cover about 10% of
 * the viewport, or the whole bbox must be on screen (a lone node).
 */
export function cameraFramesWorld(camera: CameraTransform, bbox: Bounds, w: number, h: number): boolean {
  const { x, y, k } = camera;
  if (!Number.isFinite(k) || !(k > 0) || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (!(w > 0) || !(h > 0)) return false;
  const left = -x / k;
  const right = (w - x) / k;
  const top = -y / k;
  const bottom = (h - y) / k;
  const pad = Math.max(0.1 * Math.max(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY), 24 / k);
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  if (cx >= bbox.minX - pad && cx <= bbox.maxX + pad && cy >= bbox.minY - pad && cy <= bbox.maxY + pad) return true;
  const ow = Math.min(right, bbox.maxX) - Math.max(left, bbox.minX);
  const oh = Math.min(bottom, bbox.maxY) - Math.max(top, bbox.minY);
  if (ow < 0 || oh < 0) return false;
  if (ow * oh >= 0.1 * (right - left) * (bottom - top)) return true;
  return bbox.minX >= left && bbox.maxX <= right && bbox.minY >= top && bbox.maxY <= bottom;
}
