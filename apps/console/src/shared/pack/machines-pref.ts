"use client";
import { useSyncExternalStore } from "react";

const KEY = "wolfpack:sidebar-machines";
const subscribers = new Set<() => void>();
let memory: boolean | null = null;

function read(): boolean {
  if (memory !== null) return memory;
  try {
    const saved = window.localStorage.getItem(KEY);
    return (saved ?? window.localStorage.getItem("wolfpack:sidebar-pack-open")) === "1";
  } catch {
    return false;
  }
}
function subscribe(f: () => void): () => void {
  subscribers.add(f);
  window.addEventListener("storage", f);
  return () => {
    subscribers.delete(f);
    window.removeEventListener("storage", f);
  };
}

export function useMachinesShown(): [boolean, () => void] {
  const shown = useSyncExternalStore(subscribe, read, () => false);
  const toggle = () => {
    try {
      window.localStorage.setItem(KEY, shown ? "0" : "1");
      memory = null;
    } catch {
      memory = !shown;
    }
    subscribers.forEach((f) => f());
  };
  return [shown, toggle];
}
