"use client";

/**
 * The area the floating chat bar centres on: the pane host (both panes together; `[data-testid="pane-host"]`), not one page's column. The rect is {left, width} in viewport px, re-measured once per animation
 * frame when the column resizes, the window resizes, or a transition ends (the sidebar sliding open moves the column without a resize event).
 */
import { useSyncExternalStore } from "react";

export interface AreaRect {
  left: number;
  width: number;
}

const EMPTY: AreaRect = { left: 0, width: 0 };
/** A side panel that sits over the column's right side (the work reader): the column ends at its left edge. */
let cover: HTMLElement | null = null;

/** The column cut at a covering panel's left edge; unchanged when there is no panel, it lies past the column, or it would leave nothing. */
export function clipColumn(col: AreaRect, coverLeft: number | null): AreaRect {
  if (coverLeft === null || coverLeft >= col.left + col.width || coverLeft <= col.left) return col;
  return { left: col.left, width: coverLeft - col.left };
}
let rect: AreaRect = EMPTY;
const subs = new Set<() => void>();
let ro: ResizeObserver | null = null;
let observed: Element | null = null;
let frame = 0;

const target = (): Element | null => (typeof document === "undefined" ? null : document.querySelector('[data-testid="pane-host"]'));

function measure() {
  observeTarget(); // the host may have mounted since the last look
  const r = target()?.getBoundingClientRect() ?? EMPTY; // nothing to measure: back to "unknown", so the bar centres on the window
  const c = clipColumn({ left: r.left, width: r.width }, cover && r.width > 0 ? cover.getBoundingClientRect().left : null);
  if (c.left === rect.left && c.width === rect.width) return;
  rect = c;
  for (const cb of subs) cb();
}
/** A transition that can move the column is one on the column or an element holding it; every other transition on the page (hover fades) is ignored. */
const onTransitionEnd = (e: Event) => {
  const col = target();
  if (col && e.target instanceof Node && e.target.contains(col)) schedule();
};
const schedule = () => {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    measure();
  });
};
function observeTarget() {
  const el = target();
  if (el === observed) return;
  if (observed) ro?.unobserve(observed);
  observed = el;
  if (el) ro?.observe(el);
}

/** A side panel over the column's right side hands over its element (null on unmount): the bar centres left of it. */
export function registerCover(el: HTMLElement | null): void {
  if (cover === el) return;
  if (cover && ro) ro.unobserve(cover);
  cover = el;
  if (el && ro) ro.observe(el);
  if (subs.size > 0) schedule();
}

function subscribe(cb: () => void): () => void {
  if (subs.size === 0) {
    ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    window.addEventListener("resize", schedule);
    document.addEventListener("transitionend", onTransitionEnd, true);
    observeTarget();
    measure();
  }
  subs.add(cb);
  return () => {
    subs.delete(cb);
    if (subs.size > 0) return;
    ro?.disconnect();
    ro = null;
    observed = null;
    window.removeEventListener("resize", schedule);
    document.removeEventListener("transitionend", onTransitionEnd, true);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
}

/** The pane area's rect; width 0 until something is measured (barGeometry then centres on the window). */
export function usePaneAreaRect(): AreaRect {
  return useSyncExternalStore(
    subscribe,
    () => rect,
    () => EMPTY,
  );
}
