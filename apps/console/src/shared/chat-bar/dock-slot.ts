"use client";

/**
 * The dock slots: the empty box a pane's thread page leaves where its composer used to be. One per pane, keyed by the pane's id. While the
 * focused pane's slot is registered and its thread is the one the bar is attached to, the floating chat bar moves into it and is that page's
 * composer, the same component with the same state, not a second one.
 */
import { useSyncExternalStore } from "react";

const slots = new Map<string, HTMLElement>();
const subs = new Set<() => void>();

/** A pane's thread page hands over its slot element (null on unmount). */
export function setDockSlot(paneId: string, el: HTMLElement | null): void {
  if ((slots.get(paneId) ?? null) === el) return;
  if (el) slots.set(paneId, el);
  else slots.delete(paneId);
  for (const cb of subs) cb();
}

/** Takes back a slot only if it is still `el`: a hidden page leaving must not clear the one the shown page just set. */
export function clearDockSlot(paneId: string, el: HTMLElement | null): void {
  if (el && slots.get(paneId) === el) setDockSlot(paneId, null);
}

/** The slot of pane `paneId`, null when it has none (or `paneId` is null). */
export function useDockSlot(paneId: string | null): HTMLElement | null {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
    () => (paneId ? (slots.get(paneId) ?? null) : null),
    () => null,
  );
}
