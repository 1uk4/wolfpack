"use client";
// Shared live pieces of the Loops page: the run status dot and the one 1s clock.
import { useSyncExternalStore, type ReactNode } from "react";
import { StatusDot, type StatusTone } from "../../../shared/ui/badge";
import type { RunStatus } from "../model";

const TONE: Record<RunStatus, StatusTone> = {
  ok: "online",
  running: "online", // StatusTone has no accent tone (shared badge.tsx, not ours): RunDot overrides the colour to primary
  waiting: "attention",
  failed: "error",
  skipped: "offline",
};
/** Status dot of a run: running is a pulsing accent dot, waiting a gently breathing warning dot, the rest are still (keyframes in tokens.css). */
export function RunDot({ status }: { status: RunStatus }): ReactNode {
  return (
    <span data-loop-dot={status} className="inline-flex">
      <StatusDot tone={TONE[status]} label={status} className={status === "running" ? "bg-primary" : undefined} />
    </span>
  );
}

// One shared 1s clock: only the leaf components below subscribe, so a tick never re-renders the table.
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | undefined;
let clockNow = Date.now();
function subscribeClock(cb: () => void): () => void {
  clockListeners.add(cb);
  clockNow = Date.now();
  clockTimer ??= setInterval(() => {
    clockNow = Date.now();
    clockListeners.forEach((l) => l());
  }, 1000);
  return () => {
    clockListeners.delete(cb);
    if (clockListeners.size === 0) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  };
}
export const useNow = (): number =>
  useSyncExternalStore(
    subscribeClock,
    () => clockNow,
    () => clockNow,
  );
/** The clock rounded down to the minute: subscribers re-render once a minute, not every second. */
export const useMinute = (): number =>
  useSyncExternalStore(
    subscribeClock,
    () => Math.floor(clockNow / 60_000) * 60_000,
    () => Math.floor(clockNow / 60_000) * 60_000,
  );
