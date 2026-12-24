// The Pack panel's 30-minute load line (work-wolfpack-5wm3L66): kept in the browser only, one point per machine per workerd report.
import type { LoadMachine } from "./pack-load";

export interface LoadPoint {
  at: number;
  pct: number;
}
export type LoadHistory = Record<string, LoadPoint[]>;
/** The line shows the last 30 min; live points (about 1 s apart) are capped at 300 so a long-open tab stays small. */
export const HISTORY_MS = 30 * 60_000;
export const HISTORY_MAX = 300;
const trim = (pts: LoadPoint[]): LoadPoint[] => {
  const from = pts[pts.length - 1]!.at - HISTORY_MS;
  return pts.filter((p) => p.at >= from).slice(-HISTORY_MAX);
};

/** Add each online machine's load (the higher of CPU and RAM) once per report (same `at` = same report); drop machines no longer listed. Returns a new object. */
export function appendHistory(prev: LoadHistory, machines: LoadMachine[]): LoadHistory {
  const next: LoadHistory = {};
  for (const m of machines) {
    const old = prev[m.id] ?? [];
    const last = old[old.length - 1];
    if (!m.online || m.loadPct === undefined || m.at === undefined || last?.at === m.at) {
      next[m.id] = old;
      continue;
    }
    next[m.id] = trim([...old, { at: m.at, pct: m.loadPct }]);
  }
  return next;
}

/** One live `presence.load` point (about 1 s apart) for a machine: skipped when it is not newer than the last point, so the 30 s poll and the stream never double up or go back. */
export function appendLive(prev: LoadHistory, machineId: string, point: LoadPoint): LoadHistory {
  const old = prev[machineId] ?? [];
  if (old.length && point.at <= old[old.length - 1]!.at) return prev;
  return { ...prev, [machineId]: trim([...old, point]) };
}
