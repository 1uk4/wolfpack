/** Blur radius in bitmap cells for a blur given in world units: at least 1 cell, 0 when the blur is 0. */
export function blurRadiusOf(blur: number, cell: number): number {
  if (!(blur > 0) || !(cell > 0)) return 0;
  return Math.max(1, Math.round(blur / cell));
}

/** One 1-D box pass along a line of `count` cells (`step` apart, starting at `start`); cells outside the plane count as 0. */
function boxLine(src: Float32Array, dst: Float32Array, start: number, step: number, count: number, radius: number): void {
  const width = 2 * radius + 1;
  let window = 0;
  for (let i = 0; i <= Math.min(radius, count - 1); i++) window += src[start + i * step]!;
  for (let i = 0; i < count; i++) {
    dst[start + i * step] = window / width;
    const leaving = i - radius;
    const entering = i + radius + 1;
    if (leaving >= 0) window -= src[start + leaving * step]!;
    if (entering < count) window += src[start + entering * step]!;
  }
}

/**
 * One blur round on a w×h plane of floats: a horizontal then a vertical box pass of the given radius.
 * Returns a new plane; the total stays the same while the mass is clear of the edges. Radius 0 copies.
 */
export function boxBlurRound(plane: Float32Array, w: number, h: number, radius: number): Float32Array {
  if (radius <= 0) return Float32Array.from(plane);
  const mid = new Float32Array(plane.length);
  for (let y = 0; y < h; y++) boxLine(plane, mid, y * w, 1, w, radius);
  const out = new Float32Array(plane.length);
  for (let x = 0; x < w; x++) boxLine(mid, out, x, w, h, radius);
  return out;
}
