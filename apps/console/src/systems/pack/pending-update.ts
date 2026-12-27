"use client";
// A machine's "update accepted, nothing reported yet" state. Set when update.run is accepted (update_busy included), read by the machine row.
// It lives here, not in a component, so folding or unmounting a card does not lose it. The row clears it once the hub's updates view shows the
// real state (installing, a failure, a new version) or after PENDING_UPDATE_TIMEOUT_MS, when it becomes a neutral "stalled" note.
import { useSyncExternalStore } from "react";

/** How long an accepted update may show nothing before the row says no progress was reported. */
export const PENDING_UPDATE_TIMEOUT_MS = 90_000;

export interface PendingUpdate {
  /** What the updates view showed when the update was accepted; filled in by the machine cards on their first look. */
  base?: { versions: string; failed: string[] };
  /** The timeout passed with nothing reported. */
  stalled: boolean;
}

let entries: Record<string, PendingUpdate> = {};
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
const publish = (next: Record<string, PendingUpdate>): void => {
  entries = next;
  listeners.forEach((l) => l());
};

export function markPendingUpdate(machine: string): void {
  const old = timers.get(machine);
  if (old) clearTimeout(old);
  timers.set(
    machine,
    setTimeout(() => {
      timers.delete(machine);
      const e = entries[machine];
      if (e) publish({ ...entries, [machine]: { ...e, stalled: true } });
    }, PENDING_UPDATE_TIMEOUT_MS),
  );
  publish({ ...entries, [machine]: { stalled: false } });
}

export function setPendingBase(machine: string, base: NonNullable<PendingUpdate["base"]>): void {
  const e = entries[machine];
  if (!e) return;
  if (e.base && e.base.versions === base.versions && e.base.failed.length === base.failed.length && e.base.failed.every((n, i) => n === base.failed[i])) return;
  publish({ ...entries, [machine]: { ...e, base } });
}

export function clearPendingUpdate(machine: string): void {
  const t = timers.get(machine);
  if (t) clearTimeout(t);
  timers.delete(machine);
  if (!(machine in entries)) return;
  const next = { ...entries };
  delete next[machine];
  publish(next);
}

export function clearAllPendingUpdates(): void {
  for (const m of Object.keys(entries)) clearPendingUpdate(m);
}

export const usePendingUpdates = (): Record<string, PendingUpdate> =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => entries,
    () => entries,
  );
