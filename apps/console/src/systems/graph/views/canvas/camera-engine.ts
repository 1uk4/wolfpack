/**
 * The camera of the graph map: transform (screen = world * k + (x, y)), wheel ease, pan, pinch, fit and resize.
 * Pure state plus functions: no DOM, no class privates. The renderer owns one `CameraState` and passes it in.
 */
import { fitTransform, type Bounds, type CameraTransform, type Point } from "../../model/geometry.ts";
import type { Camera } from "../../model/graph-persistence.ts";

export const MIN_K = 0.02;
export const MAX_K = 40;
/** Time constant of the wheel ease, ms. */
export const ZOOM_EASE_MS = 45;
/** A wheel-ease step never integrates less or more than this, ms. */
const EASE_DT_MIN = 8;
const EASE_DT_MAX = 100;
/** Time constant of the focus-flight glide, ms. */
const FLIGHT_EASE_MS = 60;
/** The viewport is not laid out below this many CSS px; nothing is fitted. */
const MIN_VIEWPORT = 10;
/** A wheel ease closer than this (relative) to its target snaps to it. */
const SNAP_RELATIVE = 0.002;
const TOUCH_MAX_DPR = 2;

export interface CameraState {
  transform: CameraTransform;
  /** Wheel ease: the scale being eased to and the screen point it stays anchored at. */
  zoomTarget: number | null;
  zoomAnchor: Point | null;
  /** Focus flight: the transform being glided to. */
  flight: CameraTransform | null;
  /** Scale that fits the whole graph; the zoom ratio is kFit / k. */
  kFit: number;
  hasFit: boolean;
  /** Embedded graphs keep refitting on resize until the user moves the camera. */
  autoFit: boolean;
  /** CSS size of the viewport. */
  w: number;
  h: number;
  onCameraMove?: (camera: Camera) => void;
  markDirty: () => void;
}

export function createCameraState(hooks: { onCameraMove?: (camera: Camera) => void; markDirty: () => void }): CameraState {
  return {
    transform: { k: 1, x: 0, y: 0 },
    zoomTarget: null,
    zoomAnchor: null,
    flight: null,
    kFit: 1,
    hasFit: false,
    autoFit: false,
    w: 0,
    h: 0,
    onCameraMove: hooks.onCameraMove,
    markDirty: hooks.markDirty,
  };
}

const clampK = (k: number): number => Math.min(Math.max(k, MIN_K), MAX_K);

export function worldToScreen(t: CameraTransform, p: Point): Point {
  return { x: p.x * t.k + t.x, y: p.y * t.k + t.y };
}

export function screenToWorld(t: CameraTransform, p: Point): Point {
  return { x: (p.x - t.x) / t.k, y: (p.y - t.y) / t.k };
}

/** Every camera change goes through here: k clamps, the move is reported and the frame marked dirty. */
export function setTransform(s: CameraState, t: CameraTransform): void {
  s.transform = { k: clampK(t.k), x: t.x, y: t.y };
  s.onCameraMove?.({ ...s.transform });
  s.markDirty();
}

/** The user took the camera: a glide and a wheel ease stop, and an embedded graph stops refitting. */
export function userCamera(s: CameraState): void {
  s.autoFit = false;
  s.flight = null;
  s.zoomTarget = null;
  s.zoomAnchor = null;
}

/** A new press cancels the glide, the flight and the wheel ease. */
export function cancelMotion(s: CameraState): void {
  s.flight = null;
  s.zoomTarget = null;
  s.zoomAnchor = null;
}

export function panBy(s: CameraState, dx: number, dy: number): void {
  const t = s.transform;
  setTransform(s, { k: t.k, x: t.x + dx, y: t.y + dy });
}

/** Zoom by the ratio of finger distances about the midpoint, panning with the midpoint's own movement. */
export function pinch(s: CameraState, prev: { mid: Point; dist: number }, next: { mid: Point; dist: number }): void {
  if (!(prev.dist > 0) || !(next.dist > 0)) return;
  const t = s.transform;
  const k = clampK((t.k * next.dist) / prev.dist);
  const world = screenToWorld(t, prev.mid);
  setTransform(s, { k, x: next.mid.x - world.x * k, y: next.mid.y - world.y * k });
}

/** Wheel delta in log-scale units: pixels, lines (0.05 each) or pages (1 each). */
function wheelDelta(e: { deltaY: number; deltaMode: number }): number {
  return -e.deltaY * (e.deltaMode === 1 ? 0.05 : e.deltaMode === 2 ? 1 : 0.002);
}

/** A wheel tick sets (or moves) the eased target scale, anchored at the cursor. */
export function applyWheel(s: CameraState, e: { deltaY: number; deltaMode: number }, cursor: Point): void {
  if (!Number.isFinite(e.deltaY)) return;
  s.autoFit = false;
  s.flight = null;
  s.zoomTarget = clampK((s.zoomTarget ?? s.transform.k) * Math.exp(wheelDelta(e)));
  s.zoomAnchor = { x: cursor.x, y: cursor.y };
  s.markDirty();
}

/** One frame of camera animation: the focus-flight glide, else the wheel ease. True while something is still moving. */
export function stepZoom(s: CameraState, dtMs: number): boolean {
  const f = s.flight;
  if (f) {
    const t0 = s.transform;
    const b = 1 - Math.exp(-dtMs / FLIGHT_EASE_MS);
    const near = Math.abs(f.x - t0.x) < 0.5 && Math.abs(f.y - t0.y) < 0.5 && Math.abs(f.k - t0.k) / f.k < SNAP_RELATIVE;
    if (near) s.flight = null;
    setTransform(s, near ? f : { k: t0.k + (f.k - t0.k) * b, x: t0.x + (f.x - t0.x) * b, y: t0.y + (f.y - t0.y) * b });
    return !near;
  }
  const target = s.zoomTarget;
  const anchor = s.zoomAnchor;
  if (target === null || !anchor) return false;
  const t = s.transform;
  const dt = Math.min(Math.max(dtMs, EASE_DT_MIN), EASE_DT_MAX);
  const snap = Math.abs(target - t.k) / target < SNAP_RELATIVE;
  const k = snap ? target : t.k + (target - t.k) * (1 - Math.exp(-dt / ZOOM_EASE_MS));
  const world = screenToWorld(t, anchor);
  if (snap) {
    s.zoomTarget = null;
    s.zoomAnchor = null;
  }
  setTransform(s, { k, x: anchor.x - world.x * k, y: anchor.y - world.y * k });
  return !snap;
}

function laidOut(s: CameraState): boolean {
  return s.w >= MIN_VIEWPORT && s.h >= MIN_VIEWPORT;
}

/** Fit the box to the viewport (80 px margin, centred) and remember its scale. Skipped without a box or under a 10 px viewport. */
export function fit(s: CameraState, bbox: Bounds | null): void {
  if (!bbox || !laidOut(s)) return;
  const t = fitTransform(bbox, s.w, s.h);
  // A viewport under the 80 px margin gives k <= 0: clamp, never store a non-positive scale.
  const k = clampK(t.k);
  s.kFit = k;
  s.hasFit = true;
  cancelMotion(s);
  setTransform(s, { k, x: s.w / 2 - ((bbox.minX + bbox.maxX) / 2) * k, y: s.h / 2 - ((bbox.minY + bbox.maxY) / 2) * k });
}

/** Recompute the fit scale for the current box without moving the camera. */
export function refreshFitZoom(s: CameraState, bbox: Bounds | null): void {
  if (!bbox || !laidOut(s)) return;
  s.kFit = clampK(fitTransform(bbox, s.w, s.h).k);
}

/**
 * The viewport changed size. Once fitted the world point at the old centre stays at the new centre;
 * before the first fit, or while autoFit is on, the graph is fitted instead. kFit follows either way.
 */
export function resize(s: CameraState, cssW: number, cssH: number, bbox: Bounds | null): void {
  const oldW = s.w;
  const oldH = s.h;
  s.w = cssW;
  s.h = cssH;
  if (!s.hasFit || s.autoFit || !(oldW > 0) || !(oldH > 0)) {
    fit(s, bbox);
  } else {
    const t = s.transform;
    const centre = screenToWorld(t, { x: oldW / 2, y: oldH / 2 });
    setTransform(s, { k: t.k, x: cssW / 2 - centre.x * t.k, y: cssH / 2 - centre.y * t.k });
  }
  refreshFitZoom(s, bbox);
}

/** Backing-store size of one canvas axis: round(css * dpr), at least 1. */
export function backingSize(css: number, dpr: number): number {
  return Math.max(1, Math.round(css * dpr));
}

/** The device pixel ratio the canvas renders at: capped at 2 on coarse pointers. */
export function effectiveDpr(raw: number, coarsePointer: boolean): number {
  const dpr = raw || 1;
  return dpr > TOUCH_MAX_DPR && coarsePointer ? TOUCH_MAX_DPR : dpr;
}

/** `effectiveDpr` read from the browser. */
export function currentDpr(): number {
  return effectiveDpr(window.devicePixelRatio, window.matchMedia?.("(pointer: coarse)").matches ?? false);
}
