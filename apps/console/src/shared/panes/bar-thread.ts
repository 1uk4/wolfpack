"use client";
// Which thread the floating bar talks to (F17e-6b). The thread shown in the most recently focused pane; when no pane shows a thread the
// last one stays. The last attachment is kept per device under the old bar's key (ATTACHED_KEY, a `{wolf, slug, threadId}` ref), so a reload keeps it.
import { useEffect, useMemo, useState } from "react";
import { loadAttached, saveAttached } from "../thread/chat-bar";
import { threadSlug } from "../thread/thread-adapter";
import type { KeyValueStore } from "../thread/chat-bar";
import type { SystemManifest } from "../manifest";
import { useSystems } from "../shell/systems-context";
import type { Layout } from "./layout";
import { useLayoutOptional } from "./pane-context";
import { resolvePaneRoute } from "./resolve";

/** The thread system's single-thread route is its first route (`/threads?id=<thread>`), found through the manifest, not by path. */
export function threadRouteOf(route: string, systems: readonly SystemManifest[]): string | null {
  const r = resolvePaneRoute(route, systems);
  if (r.kind !== "route" || r.system !== "thread") return null;
  if (r.route !== systems.find((s) => s.id === "thread")?.routes[0]) return null;
  return r.query.get("id") || null;
}

/** The thread shown by the focused pane; failing that the other pane that shows one. Null when no pane shows a thread. Pure. */
export function threadInLayout(layout: Layout, systems: readonly SystemManifest[]): string | null {
  const order = [layout.focus, ...layout.panes.map((_, i) => i).filter((i) => i !== layout.focus)];
  for (const i of order) {
    const p = layout.panes[i];
    const id = p ? threadRouteOf(p.route, systems) : null;
    if (id) return id;
  }
  return null;
}

/** The thread shown by a pane other than `selfIndex`, or null when no other pane shows one. Pure. */
export function neighbourThread(layout: Layout, selfIndex: number, systems: readonly SystemManifest[]): string | null {
  for (let i = 0; i < layout.panes.length; i++) {
    if (i === selfIndex) continue;
    const id = threadRouteOf(layout.panes[i]!.route, systems);
    if (id) return id;
  }
  return null;
}

const localStore = (): KeyValueStore | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

/** The wolf of a wire id ("howler/f1" → "howler"); empty when the id carries none. */
const wolfOf = (threadId: string): string => (threadId.includes("/") ? threadId.slice(0, threadId.indexOf("/")) : "");

/** The thread id the bar is attached to, or null before anything was ever shown (and nothing was stored). */
export function useBarThread(): string | null {
  const layout = useLayoutOptional()?.layout ?? null;
  const { systems } = useSystems();
  const shown = useMemo(() => (layout ? threadInLayout(layout, systems) : null), [layout, systems]);
  const [last, setLast] = useState<string | null>(null);
  // Read after mount (a static export has no storage on the server).
  useEffect(() => {
    const stored = loadAttached(localStore());
    if (stored) setLast((cur) => cur ?? stored.threadId);
  }, []);
  useEffect(() => {
    if (!shown) return;
    setLast(shown);
    const wolf = wolfOf(shown);
    if (wolf) saveAttached(localStore(), { wolf, slug: threadSlug(wolf, shown), threadId: shown });
  }, [shown]);
  return shown ?? last;
}
