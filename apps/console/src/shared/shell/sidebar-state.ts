import { useSyncExternalStore } from "react";

// Whether the desktop sidebar is open, kept per browser (the old sidebar's `wolfpack:sidebar-open` key). Open until the owner collapses it.
export const SIDEBAR_KEY = "wolfpack:sidebar-open";

type Store = Pick<Storage, "getItem" | "setItem">;

export function readSidebarOpen(store: Store): boolean {
  try {
    return store.getItem(SIDEBAR_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeSidebarOpen(store: Store, open: boolean): void {
  try {
    store.setItem(SIDEBAR_KEY, open ? "1" : "0");
  } catch {
    /* private mode: the choice lasts this page only */
  }
}

/** Wolves whose thread group the owner folded in the list, kept per browser. */
export const COLLAPSED_KEY = "wolfpack:sidebar-collapsed-wolves";

/** Threads whose helpers the owner folded, kept per browser. */
export const COLLAPSED_THREADS_KEY = "wolfpack:sidebar-collapsed-threads";

/** Machines the owner folded in the list, kept per browser. */
export const COLLAPSED_MACHINES_KEY = "wolfpack:sidebar-collapsed-machines";

export function readCollapsed(store: Store, key: string): string[] {
  try {
    const v: unknown = JSON.parse(store.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function writeCollapsed(store: Store, key: string, ids: readonly string[]): void {
  try {
    store.setItem(key, JSON.stringify(ids));
  } catch {
    /* private mode: the fold lasts this page only */
  }
}

/** What the desktop sidebar tells the pane headers: whether it is showing, and how to open it. A collapsed sidebar lets the first pane header host the toggle. */
export interface SidebarShare {
  shown: boolean;
  open: () => void;
}
let share: SidebarShare = { shown: true, open: () => {} };
const shareListeners = new Set<() => void>();
export function publishSidebar(next: SidebarShare): void {
  if (next.shown === share.shown && next.open === share.open) return;
  share = next;
  for (const fn of [...shareListeners]) fn();
}
export function useSidebarShare(): SidebarShare {
  return useSyncExternalStore(
    (fn) => {
      shareListeners.add(fn);
      return () => void shareListeners.delete(fn);
    },
    () => share,
    () => share,
  );
}
