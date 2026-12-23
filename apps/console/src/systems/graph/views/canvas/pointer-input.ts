/**
 * Pointer input of the graph map: picking, node press / drag / click, pan, pinch, wheel, hover and the live-overlay hand-off.
 * The renderer builds one `PointerDeps` (its camera, sim and hover state plus a few accessors) and wires the returned handlers to the canvas.
 */
import type { CameraTransform, Point } from "../../model/geometry.ts";
import { applyWheel, cancelMotion, panBy, pinch, worldToScreen, screenToWorld, type CameraState } from "./camera-engine.ts";
import { setHover, type HoverState } from "./frame-loop.ts";
import type { OverlayHit } from "./live-overlay.ts";
import type { CanvasNode, RendererCallbacks } from "./map-types.ts";
import { isOverlayNode } from "../../model/force-sim.ts";
import { beginDrag as beginSimDrag, endDrag as endSimDrag, type SimState } from "./sim-driver.ts";

/** A Workspace layer node floats above the graph: holding it never warms the sim. */
const beginDrag = (s: SimState, id: string): void => {
  if (!isOverlayNode(id)) beginSimDrag(s);
};
const endDrag = (s: SimState, id: string, wasDrag: boolean): void => {
  if (!isOverlayNode(id)) endSimDrag(s, wasDrag);
};

/** Screen px around a node's disc edge that still count as a hit. */
export const PICK_PAD = 10;
/** A press that moves no further than this is a click. */
export const CLICK_SLOP = 4;

/** A node as the sim holds it: the data fields plus the pin. */
export type PinNode = CanvasNode & { fx?: number | null; fy?: number | null };

export interface PointerLike {
  clientX: number;
  clientY: number;
  pointerType: string;
  pointerId: number;
  button: number;
  preventDefault?: () => void;
}

export interface WheelLike {
  clientX: number;
  clientY: number;
  deltaY: number;
  deltaMode: number;
  preventDefault: () => void;
}

export interface PointerDeps {
  camera: CameraState;
  sim: SimState;
  hover: HoverState<PinNode>;
  markDirty: () => void;
  nodes: () => readonly PinNode[];
  /** Effective visibility (route-hidden nodes are not pickable); null = all. */
  visible: () => ReadonlySet<string> | null;
  radiusOf: (n: PinNode) => number;
  /** How far a node is DRAWN from its rest x/y right now (live branch pull); picking uses the drawn spot, a drag still writes rest. */
  shiftOf?: (id: string) => { x: number; y: number } | undefined;
  callbacks: RendererCallbacks;
  /** The overlay thing under a screen point (touch gets a bigger pad inside), or null. */
  overlayHit: (pos: Point, pointerType: string) => OverlayHit | null;
  setOverlayHover: (hit: OverlayHit | null) => void;
  /** The den icon: is it under the point, follow the pointer (world units), drop it pinned, release it (true when it was pinned). */
  denHit?: (pos: Point, pointerType: string) => boolean;
  denDragTo?: (x: number, y: number) => void;
  denDrop?: () => void;
  denUnpin?: () => boolean;
  /** The group bubble under a world point. */
  groupAt: (wx: number, wy: number) => { id: string } | null;
  zoomToGroup: (id: string) => void;
  /** The canvas' client rect origin. */
  rect: () => { left: number; top: number };
  setCursor: (cursor: string) => void;
  capture: (pointerId: number) => void;
  release: (pointerId: number) => void;
}

/**
 * The nearest visible node whose disc edge is within PICK_PAD screen px of the point; a tie goes to the first.
 * World-space scan with no per-move allocation: screen distance = world distance × k.
 */
export function pickNode(
  nodes: readonly PinNode[],
  visible: ReadonlySet<string> | null,
  radiusOf: (n: PinNode) => number,
  t: CameraTransform,
  px: number,
  py: number,
  shiftOf?: (id: string) => { x: number; y: number } | undefined,
): PinNode | null {
  const wx = (px - t.x) / t.k;
  const wy = (py - t.y) / t.k;
  let best: PinNode | null = null;
  let bestScore = PICK_PAD;
  for (const n of nodes) {
    if (visible && !visible.has(n.id)) continue;
    const sh = shiftOf?.(n.id);
    const score = Math.max((Math.hypot(n.x + (sh?.x ?? 0) - wx, n.y + (sh?.y ?? 0) - wy) - radiusOf(n)) * t.k, 0);
    if (score < bestScore) {
      bestScore = score;
      best = n;
    }
  }
  return best;
}

interface Press {
  pointerId: number;
  pointerType: string;
  start: Point;
  last: Point;
  /** Past the click slop: a drag (node) or a pan (stage). */
  moved: boolean;
  node: PinNode | null;
  overlay: OverlayHit | null;
  /** The press is on the den icon (set once it passes the click slop, the den is dragged). */
  den?: boolean;
}

export function createPointerInput(deps: PointerDeps) {
  const { camera, sim, hover } = deps;
  const touches = new Map<number, Point>();
  let press: Press | null = null;
  let pinching: { mid: Point; dist: number } | null = null;

  const posOf = (e: { clientX: number; clientY: number }): Point => {
    const r = deps.rect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const pickAt = (p: Point): PinNode | null => pickNode(deps.nodes(), deps.visible(), deps.radiusOf, camera.transform, p.x, p.y, deps.shiftOf);
  const cursorAt = (p: Point): void => deps.setCursor(pickAt(p) ? "pointer" : "default");

  const measure = (): { mid: Point; dist: number } => {
    const [a, b] = [...touches.values()] as [Point, Point];
    return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  const unpin = (n: PinNode): void => {
    n.fx = null;
    n.fy = null;
  };

  /** Fewer than two fingers remain: the pinch ends and the finger left over carries on as a pan, never as a click. */
  const endPinch = (): void => {
    pinching = null;
    const rest = [...touches.entries()][0];
    press = rest ? { pointerId: rest[0], pointerType: "touch", start: rest[1], last: rest[1], moved: true, node: null, overlay: null } : null;
  };

  const onPointerDown = (e: PointerLike): void => {
    if (e.button !== 0) return; // only the primary press; right-press does nothing
    if (pinching) return; // a further finger during a pinch is ignored: no press, no pin
    const pos = posOf(e);
    cancelMotion(camera);
    camera.autoFit = false;
    if (e.pointerType === "touch") {
      touches.set(e.pointerId, pos);
      if (touches.size === 2) {
        // A second finger turns the gesture into a pinch: whatever the first one held is let go.
        if (press?.node) {
          unpin(press.node);
          endDrag(sim, press.node.id, press.moved);
        }
        press = null;
        pinching = measure();
        return;
      }
    }
    // An overlay thing under the press: remember it for the click, but do NOT take the press (pan and pinch stay the camera's).
    // A hub that replaces a graph node is that node: the press goes to the node, as before the hub existed.
    const oh = deps.overlayHit(pos, e.pointerType);
    const overlay = oh?.item.nodeId ? null : oh;
    const node = overlay ? null : pickAt(pos);
    press = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      start: pos,
      last: pos,
      moved: false,
      node,
      overlay,
      den: !oh && !node && !!deps.denHit?.(pos, e.pointerType),
    };
    if (node) {
      node.fx = node.x;
      node.fy = node.y;
      deps.setCursor("grabbing");
      deps.markDirty();
    }
    deps.capture(e.pointerId);
  };

  const onPointerMove = (e: PointerLike): void => {
    const pos = posOf(e);
    if (e.pointerType === "touch" && touches.has(e.pointerId)) touches.set(e.pointerId, pos);
    if (pinching) {
      const next = measure();
      pinch(camera, pinching, next);
      pinching = next;
      return;
    }
    const p = press;
    if (p && p.pointerId === e.pointerId) {
      const wasMoved = p.moved;
      if (!wasMoved && Math.hypot(pos.x - p.start.x, pos.y - p.start.y) > CLICK_SLOP) p.moved = true;
      if (!p.moved) return;
      if (p.node) {
        if (!wasMoved) beginDrag(sim, p.node.id);
        const w = screenToWorld(camera.transform, pos);
        const sh = deps.shiftOf?.(p.node.id); // the pointer is where the node is drawn; the pin is its rest spot
        p.node.fx = w.x - (sh?.x ?? 0);
        p.node.fy = w.y - (sh?.y ?? 0);
        deps.markDirty(); // the sim only ticks inside a frame: a drag move must wake an idle loop
      } else if (p.den) {
        const w = screenToWorld(camera.transform, pos);
        deps.denDragTo?.(w.x, w.y);
      } else {
        const from = wasMoved ? p.last : p.start;
        panBy(camera, pos.x - from.x, pos.y - from.y);
      }
      p.last = pos;
      return;
    }
    if (e.pointerType === "touch") return; // touch never hovers
    const oh = deps.overlayHit(pos, e.pointerType);
    deps.setOverlayHover(oh);
    if (oh) {
      if (hover.id && setHover(hover, null)) deps.markDirty();
      deps.setCursor("pointer");
      return;
    }
    if (deps.denHit?.(pos, e.pointerType)) {
      if (hover.id && setHover(hover, null)) deps.markDirty();
      deps.setCursor("grab"); // the Den is the one draggable overlay thing
      return;
    }
    const node = pickAt(pos);
    if (setHover(hover, node)) deps.markDirty();
    deps.setCursor(node ? "pointer" : "default");
  };

  const onPointerUp = (e: PointerLike): void => {
    const pos = posOf(e);
    deps.release(e.pointerId);
    if (e.pointerType === "touch") {
      touches.delete(e.pointerId);
      if (pinching) {
        if (touches.size < 2) endPinch();
        return;
      }
    }
    const p = press;
    if (!p || p.pointerId !== e.pointerId) return;
    press = null;
    if (p.node) {
      unpin(p.node);
      endDrag(sim, p.node.id, p.moved);
      deps.markDirty();
      if (e.pointerType !== "touch") cursorAt(pos);
      if (!p.moved) deps.callbacks.onSelect(p.node.id, worldToScreen(camera.transform, p.node));
      return;
    }
    if (p.den && p.moved) {
      deps.denDrop?.();
      return;
    }
    if (p.moved) return;
    if (p.overlay) {
      deps.callbacks.onOverlaySelect?.(p.overlay, e.pointerType);
      return;
    }
    deps.callbacks.onStageClick?.();
    // On a touch screen a tap on a group's bubble zooms to it (a mouse keeps a plain stage click).
    if (e.pointerType === "touch" || e.pointerType === "pen") {
      const w = screenToWorld(camera.transform, pos);
      const hit = deps.groupAt(w.x, w.y);
      if (hit) deps.zoomToGroup(hit.id);
    }
  };

  /** The gesture was taken away (system gesture, lost capture): like a release without a click. */
  const onPointerCancel = (e: PointerLike): void => {
    deps.release(e.pointerId);
    touches.delete(e.pointerId);
    if (pinching) {
      if (touches.size < 2) endPinch();
      return;
    }
    const p = press;
    if (!p || p.pointerId !== e.pointerId) return;
    press = null;
    if (p.den && p.moved) deps.denDrop?.();
    if (p.node) {
      unpin(p.node);
      endDrag(sim, p.node.id, p.moved);
      deps.markDirty();
      deps.setCursor("default");
    }
  };

  const onPointerLeave = (_e: PointerLike): void => {
    deps.setOverlayHover(null);
    if (press?.node && press.moved) return; // a captured drag keeps its hover
    if (setHover(hover, null)) deps.markDirty();
  };

  const onDoubleClick = (e: PointerLike): void => {
    if (deps.denHit?.(posOf(e), e.pointerType) && deps.denUnpin?.()) return;
    const node = pickAt(posOf(e));
    if (node) deps.callbacks.onNodeDoubleClick?.(node.id);
  };

  const onWheel = (e: WheelLike): void => {
    e.preventDefault();
    applyWheel(camera, e, posOf(e)); // marks the frame dirty itself
  };

  const onContextMenu = (e: { preventDefault: () => void }): void => e.preventDefault();

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onPointerLeave, onDoubleClick, onWheel, onContextMenu };
}
