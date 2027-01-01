"use client";
import { useSyncExternalStore, type CSSProperties } from "react";

const RECHECK_MS = 1000;
const INPUTS = ["pointerdown", "keydown", "touchstart"] as const; // not "wheel" or "scroll": both happen without the window being used

const listeners = new Set<() => void>();
let used = false;
let last = true;
let recheck: ReturnType<typeof setInterval> | undefined;

const look = (): boolean => typeof document === "undefined" || (!document.hidden && (used || (document.hasFocus?.() ?? true)));

/** Focus can come back with no event on this window (an iframe inside it gets it), so look again while held and visible. */
function watch(): void {
  const wanted = !last && listeners.size > 0 && !document.hidden;
  if (wanted) recheck ??= setInterval(update, RECHECK_MS);
  else {
    clearInterval(recheck);
    recheck = undefined;
  }
}

function update(): void {
  const now = look();
  const changed = now !== last;
  last = now;
  watch();
  if (changed) for (const cb of listeners) cb();
}

function onInput(): void {
  if (used) return;
  used = true;
  update();
}

function onBlur(): void {
  used = false;
  update();
}

/** Is anyone using this window: visible, and focused or being used? Endless animations rest while it is not (they cost processor time every frame). */
export function windowActive(): boolean {
  const now = look();
  // A read may be first to see a change (no event). Telling must not happen inside a React render.
  if (now !== last && listeners.size > 0) queueMicrotask(update);
  return now;
}

export function subscribeWindowActive(cb: () => void): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  const first = listeners.size === 0;
  listeners.add(cb);
  if (first) {
    window.addEventListener("focus", update);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", update);
    for (const name of INPUTS) window.addEventListener(name, onInput, { capture: true, passive: true });
    last = look();
    watch();
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size > 0) return;
    window.removeEventListener("focus", update);
    window.removeEventListener("blur", onBlur);
    document.removeEventListener("visibilitychange", update);
    for (const name of INPUTS) window.removeEventListener(name, onInput, { capture: true });
    used = false;
    watch();
  };
}

export function useWindowActive(): boolean {
  return useSyncExternalStore(subscribeWindowActive, windowActive, () => true);
}

export function useHeldAnimation(): CSSProperties | undefined {
  return useWindowActive() ? undefined : { animationPlayState: "paused" };
}
