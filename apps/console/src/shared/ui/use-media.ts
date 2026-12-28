"use client";
import { useSyncExternalStore } from "react";

const QUERY = "(min-width: 768px)";
const hasMedia = (): boolean => typeof window !== "undefined" && typeof window.matchMedia === "function";

function subscribe(onChange: () => void): () => void {
  if (!hasMedia()) return () => {};
  const mq = window.matchMedia(QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
const isWide = (): boolean => hasMedia() && window.matchMedia(QUERY).matches;

/** True at md and up (min-width 768px), from the first client render. False on the server and while hydrating, so the markup matches. */
export function useIsWide(): boolean {
  return useSyncExternalStore(subscribe, isWide, () => false);
}
