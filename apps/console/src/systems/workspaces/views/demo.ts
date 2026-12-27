"use client";
// Demo mode is on only for `#/workspaces?demo=1`; a view reads the route, the hooks take the flag as a parameter.
import { useSyncExternalStore } from "react";

const subHash = (fn: () => void) => {
  window.addEventListener("hashchange", fn);
  return () => window.removeEventListener("hashchange", fn);
};
export function useDemo(): boolean {
  return useSyncExternalStore(
    subHash,
    () => /[?&]demo=1\b/.test(window.location.hash),
    () => false,
  );
}
