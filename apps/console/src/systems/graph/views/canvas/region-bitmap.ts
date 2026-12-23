/**
 * Cluster regions: a low-resolution world bitmap of dilated cluster skeletons, blurred and blitted behind the graph.
 * The painting works on a 2D context, the blur on premultiplied floats; the canvas itself comes from the caller.
 */
import type { Point } from "../../model/geometry.ts";
import type { RegionTuning } from "../../model/settings/tuning.ts";
import type { CanvasCluster, CanvasEdge } from "./map-types.ts";
import { blurRadiusOf, boxBlurRound } from "./region-blur.ts";
import { wrapRegionLabel } from "./region-label-wrap.ts";

/** Blur rounds: three box passes approximate a gaussian. */
const BLUR_ROUNDS = 3;
/** While the sim runs the bitmap is rebuilt only every this many frames (and once at settle). */
export const REGION_REBUILD_FRAMES = 6;
/** The bitmap never covers less than this many world units per axis (a single point with no padding would divide by zero). */
const MIN_SPAN = 1;

/** Where the bitmap sits in the world and how big it is in pixels; `cell` is world units per pixel. */
export interface RegionPlan {
  x: number;
  y: number;
  w: number;
  h: number;
  cell: number;
}

/** The world rect the finished bitmap covers. */
export interface WorldRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type NodeAt = (id: string) => Point | undefined;

/** Size the bitmap: the members' extent padded by dilation + 2·blur on every side, the longest span mapped to `tuning.bitmap` px. */
export function planRegionBitmap(points: readonly Point[], tuning: Pick<RegionTuning, "dilation" | "blur" | "bitmap">): RegionPlan | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const pad = tuning.dilation + 2 * tuning.blur;
  const spanX = Math.max(maxX - minX + 2 * pad, MIN_SPAN);
  const spanY = Math.max(maxY - minY + 2 * pad, MIN_SPAN);
  const cell = Math.max(spanX, spanY) / tuning.bitmap;
  const px = (span: number) => Math.max(1, Math.ceil(span / cell - 1e-9));
  return { x: minX - pad, y: minY - pad, w: px(spanX), h: px(spanY), cell };
}

interface PaintInput {
  clusters: readonly CanvasCluster[];
  subClusters: readonly CanvasCluster[];
  edges: readonly CanvasEdge[];
  nodeAt: NodeAt;
  visible: ReadonlySet<string> | null;
  dilation: number;
}

/** One cluster at full opacity: round-capped strokes of width 2·dilation along its visible edges, then a disc for each member no stroke touched. */
function paintCluster(ctx: CanvasRenderingContext2D, c: CanvasCluster, input: PaintInput): void {
  const members = new Set(c.members.filter((id) => !input.visible || input.visible.has(id)));
  ctx.strokeStyle = c.color;
  ctx.fillStyle = c.color;
  ctx.lineWidth = 2 * input.dilation;
  ctx.lineCap = "round";
  const touched = new Set<string>();
  ctx.beginPath();
  for (const e of input.edges) {
    if (!members.has(e.from) || !members.has(e.to)) continue;
    const a = input.nodeAt(e.from);
    const b = input.nodeAt(e.to);
    if (!a || !b) continue;
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    touched.add(e.from);
    touched.add(e.to);
  }
  ctx.stroke();
  ctx.beginPath();
  for (const id of members) {
    const p = input.nodeAt(id);
    if (!p || touched.has(id)) continue;
    ctx.moveTo(p.x + input.dilation, p.y);
    ctx.arc(p.x, p.y, input.dilation, 0, Math.PI * 2);
  }
  ctx.fill();
}

/** Paint every cluster, then the sub-clusters over the top (their darker shade replaces the domain hue where they overlap). World units, mapped onto the bitmap by `plan`. */
export function paintRegions(ctx: CanvasRenderingContext2D, plan: RegionPlan, input: PaintInput): void {
  const s = 1 / plan.cell;
  ctx.setTransform(s, 0, 0, s, -plan.x * s, -plan.y * s);
  for (const c of input.clusters) paintCluster(ctx, c, input);
  for (const c of input.subClusters) paintCluster(ctx, c, input);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** `rgba` (straight, 0-255) as premultiplied floats, blurred `rounds` times with a box of `radius` cells. Interleaved RGBA, premultiplied scale 0-255. */
export function blurPremultiplied(rgba: ArrayLike<number>, w: number, h: number, radius: number, rounds: number = BLUR_ROUNDS): Float32Array {
  const planes = [0, 1, 2, 3].map(() => new Float32Array(w * h));
  for (let i = 0; i < w * h; i++) {
    const a = rgba[i * 4 + 3]!;
    for (let c = 0; c < 3; c++) planes[c]![i] = (rgba[i * 4 + c]! * a) / 255;
    planes[3]![i] = a;
  }
  const blurred = planes.map((plane) => {
    let p: Float32Array = plane;
    for (let r = 0; r < rounds; r++) p = boxBlurRound(p, w, h, radius);
    return radius > 0 ? p : Float32Array.from(plane);
  });
  const out = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 4; c++) out[i * 4 + c] = blurred[c]![i]!;
  return out;
}

/** Premultiplied floats back to straight 8-bit RGBA, with the alpha scaled by `edgeAlpha` (once). */
export function toStraightRgba(premult: Float32Array, edgeAlpha: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(premult.length);
  for (let i = 0; i < premult.length; i += 4) {
    const a = premult[i + 3]!;
    if (a > 0) for (let c = 0; c < 3; c++) out[i + c] = Math.round((premult[i + c]! * 255) / a);
    out[i + 3] = Math.round(a * edgeAlpha);
  }
  return out;
}

export interface RegionCanvas {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

export interface BuildInput extends Omit<PaintInput, "dilation"> {
  tuning: RegionTuning;
}

/** Paint, blur and scale the region bitmap. Null when regions are off or no cluster has a visible member. */
export function buildRegionBitmap(
  input: BuildInput,
  makeCanvas: (w: number, h: number) => RegionCanvas | null,
): { canvas: HTMLCanvasElement; rect: WorldRect } | null {
  const { tuning } = input;
  if (!tuning.enabled) return null;
  const points: Point[] = [];
  for (const c of [...input.clusters, ...input.subClusters]) {
    for (const id of c.members) {
      const p = input.visible && !input.visible.has(id) ? undefined : input.nodeAt(id);
      if (p) points.push(p);
    }
  }
  const plan = planRegionBitmap(points, tuning);
  if (!plan) return null;
  const target = makeCanvas(plan.w, plan.h);
  if (!target) return null;
  const { canvas, ctx } = target;
  ctx.clearRect(0, 0, plan.w, plan.h);
  paintRegions(ctx, plan, { ...input, dilation: tuning.dilation });
  const img = ctx.getImageData(0, 0, plan.w, plan.h);
  const blurred = blurPremultiplied(img.data, plan.w, plan.h, blurRadiusOf(tuning.blur, plan.cell), BLUR_ROUNDS);
  img.data.set(toStraightRgba(blurred, tuning.edgeAlpha));
  ctx.putImageData(img, 0, 0);
  return { canvas, rect: { x: plan.x, y: plan.y, w: plan.w * plan.cell, h: plan.h * plan.cell } };
}

/** Blit the bitmap over its world rect, upscaled with smoothing, at `alpha`. The context must already carry the camera. */
export function blitRegions(ctx: CanvasRenderingContext2D, bitmap: HTMLCanvasElement, rect: WorldRect, alpha: number): void {
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(bitmap, rect.x, rect.y, rect.w, rect.h);
  ctx.globalAlpha = 1;
}

export interface RegionAnchor {
  id: string;
  label: string | null;
  lines: string[] | null;
  cx: number;
  cy: number;
  color: string;
}

/** Where each cluster's label sits: the mean of its visible members. Computed whether or not the regions are drawn. */
export function regionAnchors(
  clusters: readonly CanvasCluster[],
  nodeAt: NodeAt,
  visible: ReadonlySet<string> | null,
  measure?: (s: string) => number,
): RegionAnchor[] {
  const out: RegionAnchor[] = [];
  for (const c of clusters) {
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (const id of c.members) {
      const p = visible && !visible.has(id) ? undefined : nodeAt(id);
      if (!p) continue;
      sx += p.x;
      sy += p.y;
      n++;
    }
    if (n === 0) continue;
    out.push({ id: c.id, label: c.label, lines: c.label && measure ? wrapRegionLabel(c.label, measure) : null, cx: sx / n, cy: sy / n, color: c.color });
  }
  return out;
}

/** Is a region rebuild due? At rest or at settle whenever the geometry changed; while the sim runs, only every few frames. */
export function regionRebuildDue(s: { builtVersion: number; geoVersion: number; simActive: boolean; framesSince: number }): boolean {
  if (s.builtVersion === s.geoVersion) return false;
  return !s.simActive || s.framesSince >= REGION_REBUILD_FRAMES;
}
