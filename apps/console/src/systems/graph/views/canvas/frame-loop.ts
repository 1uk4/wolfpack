/**
 * The frame loop of the graph map: one rAF that runs only while something moves, the per-tick step order, the overlay frame floor,
 * the base-layer cache decision and the hover fade. The renderer supplies the steps as `FrameHooks`; this module owns no drawing.
 */

/** Hover glow fades in and out over this long, ms. */
export const HOVER_FADE_MS = 180;
/** Stand-in frame time for the very first tick, ms. */
const FIRST_DT_MS = 16;
const FADE_EPSILON = 1e-9;
const MAX_FAULT_RETRIES = 3;

export interface FrameHooks {
  requestFrame: (cb: (ts: number) => void) => number;
  cancelFrame: (handle: number) => void;
  now: () => number;
  /** Camera glide and wheel ease; true while it still moves. */
  advanceZoom: (dtMs: number) => boolean;
  advanceHover: (dtMs: number) => boolean;
  /** One physics tick; true when it ticked. */
  advanceSim: () => boolean;
  /** The live overlay's own physics (reads node positions, never moves them). */
  overlayStep: (nowMs: number, dtSec: number) => void;
  overlayNeedsFrames: (nowMs: number) => boolean;
  /** An animated (not reduced-motion) pulse is alive. */
  pulsesAnimate: () => boolean;
  labelsNeedFrames: () => boolean;
  /** The overlay's frame floor, ms (0 = none). */
  overlayMinFrameMs: () => number;
  /** Draw; `forceBase` makes the base layers redraw. The hook calls `beginDraw` first. */
  draw: (forceBase: boolean) => void;
}

export interface FrameState {
  raf: number | null;
  destroyed: boolean;
  /** The base layers are stale (markDirty). */
  dirty: boolean;
  /** Only the overlay changed (requestRedraw): the cached base can be reused. */
  overlayDirty: boolean;
  /** The previous tick ran a base animation: the next draw is a full one, so the settle frame lands. */
  lastBaseAnim: boolean;
  /** The last tick animated only the overlay: the next ticks may wait out its frame floor. */
  overlayOnlyAnim: boolean;
  lastTickAt: number;
  lastDrawAt: number;
  animating: boolean;
  /** Consecutive ticks that threw; a few are retried, then the loop waits for the next request. */
  faults: number;
}

export interface FrameLoop {
  state: FrameState;
  markDirty(): void;
  requestRedraw(): void;
  schedule(): void;
  /** Start a draw: returns whether the base is stale, and clears the dirty flags. */
  beginDraw(forceBase: boolean): boolean;
  destroy(): void;
}

export function createFrameLoop(hooks: FrameHooks): FrameLoop {
  const state: FrameState = {
    raf: null,
    destroyed: false,
    dirty: false,
    overlayDirty: false,
    lastBaseAnim: false,
    overlayOnlyAnim: false,
    lastTickAt: 0,
    lastDrawAt: 0,
    animating: false,
    faults: 0,
  };

  const schedule = (): void => {
    if (state.destroyed || state.raf !== null) return;
    state.raf = hooks.requestFrame(tick);
  };

  function tick(): void {
    state.raf = null;
    if (state.destroyed) return;
    try {
      step();
      state.faults = 0;
    } catch (err) {
      // The error surfaces, but the loop is not left dead: the next draw is a full one and a few retries are queued.
      state.dirty = true;
      state.lastBaseAnim = true;
      if (++state.faults <= MAX_FAULT_RETRIES) schedule();
      throw err;
    }
  }

  function step(): void {
    state.raf = null;
    if (state.destroyed) return;
    const now = hooks.now();
    // Only the overlay is animating and nothing else asked for a frame: wait out its frame floor without stepping or drawing
    // (a 120 Hz screen must not run the overlay at 120 fps). lastTickAt stays put, so the next step's dt covers the wait.
    if (state.overlayOnlyAnim && !state.dirty && !state.overlayDirty && !state.lastBaseAnim) {
      const floor = hooks.overlayMinFrameMs();
      if (floor > 0 && now - state.lastDrawAt < floor) {
        schedule();
        return;
      }
    }
    const dt = state.lastTickAt > 0 ? now - state.lastTickAt : FIRST_DT_MS;
    state.lastTickAt = now;
    const wasDirty = state.dirty;
    const zoomAnim = hooks.advanceZoom(dt);
    const simAnim = hooks.advanceSim();
    const hoverAnim = hooks.advanceHover(dt);
    hooks.overlayStep(now, dt / 1000);
    const overlayAnim = hooks.overlayNeedsFrames(now);
    const baseAnim = hoverAnim || zoomAnim || simAnim || hooks.pulsesAnimate();
    const forceBase = baseAnim || state.lastBaseAnim;
    state.lastBaseAnim = baseAnim;
    // When ONLY the overlay animates, frames are overlay-only (cached base) and capped at the overlay's frame floor.
    const onlyOverlay = overlayAnim && !forceBase && !wasDirty;
    if (!(onlyOverlay && now - state.lastDrawAt < hooks.overlayMinFrameMs())) {
      hooks.draw(forceBase);
      state.lastDrawAt = now;
    }
    state.animating = baseAnim || overlayAnim || hooks.labelsNeedFrames();
    state.overlayOnlyAnim = overlayAnim && !baseAnim;
    if (state.animating) schedule();
    else state.lastTickAt = 0; // idle: the first frame after the gap steps by one nominal frame, not the whole gap
  }

  return {
    state,
    schedule,
    markDirty() {
      if (state.destroyed) return; // a late call after destroy must not start a frame loop
      state.dirty = true;
      schedule();
    },
    requestRedraw() {
      if (state.destroyed) return;
      state.overlayDirty = true;
      schedule();
    },
    beginDraw(forceBase) {
      const stale = state.dirty || forceBase;
      state.dirty = false;
      state.overlayDirty = false;
      return stale;
    },
    destroy() {
      state.destroyed = true;
      if (state.raf !== null) hooks.cancelFrame(state.raf);
      state.raf = null;
    },
  };
}

/** The key of everything the base layers read that can change without a markDirty. */
export function baseCacheKey(p: {
  tx: number;
  ty: number;
  k: number;
  dpr: number;
  pxW: number;
  pxH: number;
  geoVersion: number;
  regionVersion: number;
  hoverId: string;
  hoverFade: number;
  pulseCount: number;
}): string {
  return `${p.tx}|${p.ty}|${p.k}|${p.dpr}|${p.pxW}|${p.pxH}|${p.geoVersion}|${p.regionVersion}|${p.hoverId}|${p.hoverFade}|${p.pulseCount}`;
}

/** The cached base is reused only when it exists, the base is not stale, the sim is at rest and the key matches. */
export function canReuseBase(s: { hasLayer: boolean; stale: boolean; simActive: boolean; key: string; lastKey: string }): boolean {
  return s.hasLayer && !s.stale && !s.simActive && s.key === s.lastKey;
}

/** The hovered node and its fade. The node outlives its id until the fade-out ends. */
export interface HoverState<N extends { id: string }> {
  id: string | null;
  node: N | null;
  fade: number;
  target: 0 | 1;
}

export function createHover<N extends { id: string }>(): HoverState<N> {
  return { id: null, node: null, fade: 0, target: 0 };
}

/** Point the hover at a node (or none). Returns false when it already was. */
export function setHover<N extends { id: string }>(h: HoverState<N>, node: N | null): boolean {
  if ((node?.id ?? null) === h.id) return false;
  h.id = node?.id ?? null;
  h.target = node ? 1 : 0;
  if (node) h.node = node;
  return true;
}

/** Move the fade toward its target at 1 per HOVER_FADE_MS, starting from where it is. True while still fading. */
export function advanceHover<N extends { id: string }>(h: HoverState<N>, dtMs: number): boolean {
  if (h.fade === h.target) {
    if (h.target === 0) h.node = null;
    return false;
  }
  const step = dtMs / HOVER_FADE_MS;
  h.fade = h.target === 1 ? Math.min(1, h.fade + step) : Math.max(0, h.fade - step);
  if (Math.abs(h.fade - h.target) < FADE_EPSILON) h.fade = h.target;
  if (h.fade === h.target) {
    if (h.target === 0) h.node = null;
    return false;
  }
  return true;
}
