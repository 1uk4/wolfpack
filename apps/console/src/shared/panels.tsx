"use client";
// Panel views (decision 0115): a system lists a `panel` in its manifest; the page of a nav group (Knowledge) collects the panels of the enabled
// systems of that group and hosts them as tabs. Mirrors slots.tsx: the page never imports the contributor.
import { useContext, useEffect, useState } from "react";
import type { NavGroup, PanelView, SystemId, SystemManifest } from "./manifest";
import { PREF_KEYS } from "./prefs/keys";
import { SystemsContext } from "./slots";

/** The panels of the systems in `group` that are not hidden (a required system is never hidden), by `order` then manifest order. Pure. */
export function panelViewsOf(systems: readonly SystemManifest[], hidden: Iterable<SystemId>, group: NavGroup): PanelView[] {
  const off = new Set(hidden);
  const out: PanelView[] = [];
  for (const s of systems) {
    if (!s.panel || (!s.required && off.has(s.id))) continue;
    if (s.nav.some((n) => n.group === group)) out.push(s.panel);
  }
  return out
    .map((p, i) => ({ p, i }))
    .sort((a, b) => (a.p.order ?? 100) - (b.p.order ?? 100) || a.i - b.i)
    .map((x) => x.p);
}

/** The panel views of `group`. Like useSlotViews, the hidden-systems pref is read once on mount; until then no panel is offered. */
export function usePanelViews(prefs: { read<T>(key: string): Promise<{ value: T | null }> }, group: NavGroup): PanelView[] {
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
  if (hidden === null) return [];
  return panelViewsOf(systems, hidden, group);
}
