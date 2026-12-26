"use client";
// Slots (decision 0101): a system lists a view under `slots` in its manifest; the host system (Graph) renders the views of every enabled
// system for its slot and hands them a small host API. The host never imports the contributor, and a system that is off contributes nothing.
import { createContext, useContext, useEffect, useState, type ComponentType } from "react";
import type { SlotName, SlotProps, SystemId, SystemManifest } from "./manifest";
import { PREF_KEYS } from "./prefs/keys";

/** The manifests of the app, provided once by <App>. Absent (a bare test render): no slot has any view. */
export const SystemsContext = createContext<readonly SystemManifest[]>([]);

/** The views for `slot`, in manifest order, from systems that are not in the hidden set. A required system is never hidden. Pure. */
export function slotViewsOf<S extends SlotName>(
  systems: readonly Pick<SystemManifest, "id" | "required" | "slots">[],
  hidden: Iterable<SystemId>,
  slot: S,
): ComponentType<SlotProps[S]>[] {
  const off = new Set(hidden);
  const out: ComponentType<SlotProps[S]>[] = [];
  for (const s of systems) {
    if (!s.required && off.has(s.id)) continue;
    const v = s.slots[slot];
    if (v) out.push(v as ComponentType<SlotProps[S]>);
  }
  return out;
}

/**
 * The views contributed to `slot` by the enabled systems. The hidden-systems pref is read once when the host mounts (switching a system on or
 * off takes effect the next time the host page opens); until it has been read, or when it cannot be, no system is taken as off.
 */
export function useSlotViews<S extends SlotName>(prefs: { read<T>(key: string): Promise<{ value: T | null }> }, slot: S): ComponentType<SlotProps[S]>[] {
  const systems = useContext(SystemsContext);
  const [hidden, setHidden] = useState<readonly SystemId[] | null>(null);
  useEffect(() => {
    let gone = false;
    prefs.read<SystemId[]>(PREF_KEYS.hiddenSystems).then(
      (r) => {
        if (!gone) setHidden(Array.isArray(r.value) ? r.value : []);
      },
      () => {
        if (!gone) setHidden([]);
      },
    );
    return () => {
      gone = true;
    };
  }, [prefs]);
  // Not read yet: contribute nothing, so a system that is off never flashes its view.
  if (hidden === null) return [];
  return slotViewsOf(systems, hidden, slot);
}
