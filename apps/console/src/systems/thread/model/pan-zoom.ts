// Pure pan/zoom math for a box drawn inside a viewport (the plan graph, the diagram overlay). Origin top-left; boxes and viewports are {w, h}.
export interface Viewport {
  zoom: number;
  x: number;
  y: number;
}
export type GraphView = Viewport;
type Box = { w: number; h: number };
type Point = { x: number; y: number };

export const ZOOM_MAX = 4;
export const FIT_ZOOM_MAX = 1.5;
const FIT_PAD = 16;
const FIT_ZOOM_MIN = 0.02;
const EDGE = 8;
const WHEEL_RATE = 0.0015;
const LINE_PX = 16;

/** The zoom that fits the whole box inside the viewport, less the padding. */
export function fitZoomFor(box: Box, viewport: Box): number {
  if (viewport.w === 0 || viewport.h === 0 || box.w === 0) return 1;
  const byW = (viewport.w - FIT_PAD) / box.w;
  const byH = box.h === 0 ? Infinity : (viewport.h - FIT_PAD) / box.h;
  return Math.max(FIT_ZOOM_MIN, Math.min(byW, byH, FIT_ZOOM_MAX));
}

/** The box centred in the viewport at `zoom`. */
export function fitGraphView(box: Box, viewport: Box, zoom: number): Viewport {
  return { zoom, x: (viewport.w - box.w * zoom) / 2, y: (viewport.h - box.h * zoom) / 2 };
}

/** Zoom by `factor` keeping the point under `focus` still; at or below the floor the fitted, centred view wins. */
export function zoomedGraphView(view: Viewport, factor: number, floor: number, focus: Point, box: Box, viewport: Box): Viewport {
  const next = Math.min(ZOOM_MAX, Math.max(floor, view.zoom * factor));
  if (next === view.zoom) return view;
  if (next <= floor) return fitGraphView(box, viewport, floor);
  const k = next / view.zoom;
  return { zoom: next, x: focus.x - (focus.x - view.x) * k, y: focus.y - (focus.y - view.y) * k };
}

/** The opening view of a zoomable box: whole when it stays legible, else fitted by height and panned from the left edge. */
export function fitFloorView(box: Box, viewport: Box, minScale: number): Viewport {
  if (box.w <= 0 || box.h <= 0 || viewport.w <= 0 || viewport.h <= 0) return { zoom: 1, x: 0, y: 0 };
  let zoom = Math.min(1, (viewport.w - FIT_PAD) / box.w, (viewport.h - FIT_PAD) / box.h);
  if (zoom < minScale) zoom = Math.min(1, Math.max(minScale, (viewport.h - FIT_PAD) / box.h));
  const axis = (v: number, b: number): number => (b * zoom <= v ? (v - b * zoom) / 2 : EDGE);
  return { zoom, x: axis(viewport.w, box.w), y: axis(viewport.h, box.h) };
}

/** The zoom factor for one wheel event; line-mode deltas count 16px a line. */
export function wheelZoomFactor(deltaY: number, deltaMode: number): number {
  return Math.exp(-(deltaMode === 1 ? deltaY * LINE_PX : deltaY) * WHEEL_RATE);
}

const FALLBACK: Box = { w: 600, h: 400 };
const usable = (n: number): boolean => Number.isFinite(n) && n > 0;

/** The size an SVG draws at: its viewBox, else its width and height, else 600x400. */
export function naturalSizeOf(svgText: string): Box {
  const vb = /viewBox\s*=\s*["']([^"']*)["']/i
    .exec(svgText)?.[1]
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (vb && vb.length >= 4 && usable(vb[vb.length - 2]!) && usable(vb[vb.length - 1]!)) return { w: vb[vb.length - 2]!, h: vb[vb.length - 1]! };
  const attr = (name: string): number => parseFloat(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(svgText)?.[1] ?? "");
  const w = attr("width");
  const h = attr("height");
  return usable(w) && usable(h) ? { w, h } : FALLBACK;
}
