"use client";
import { useSyncExternalStore } from "react";
import { motionEnabled } from "./motion-flag";

export { motionEnabled };

function subscribe(cb: () => void): () => void {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined" || !document.documentElement) return () => {};
  const obs = new MutationObserver(cb);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
  return () => obs.disconnect();
}

/** Reactive `motionEnabled()`. */
export function useMotionEnabled(): boolean {
  return useSyncExternalStore(subscribe, motionEnabled, () => true);
}
