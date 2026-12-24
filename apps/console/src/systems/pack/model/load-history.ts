// The Pack panel's 30-minute load line (work-wolfpack-5wm3L66): kept in the browser only, one point per machine per workerd report.
import type { LoadMachine } from "./pack-load";

export interface LoadPoint {
  at: number;
  pct: number;
}
export type LoadHistory = Record<string, LoadPoint[]>;
/** workerd reports every 30 s: 60 points are 30 min. */
export const HISTORY_MAX = 60;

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
    next[m.id] = [...old, { at: m.at, pct: m.loadPct }].slice(-HISTORY_MAX);
  }
  return next;
}

/** The line shows the last 30 min; older points are dropped. `at` is in ms. */
export const HISTORY_WINDOW_MS = 30 * 60_000;
export function pruneHistory(h: LoadHistory, now: number): LoadHistory {
  const out: LoadHistory = {};
  for (const [id, pts] of Object.entries(h)) out[id] = pts.filter((p) => p.at >= now - HISTORY_WINDOW_MS);
  return out;
}

// One store for every mount, so the line survives folding the panel and navigating; sessionStorage (per hub) carries it over a reload.
let cache: { key: string; data: LoadHistory } | undefined;
const storageKey = (hub: string) => `wolfpack:pack-load-history:${hub}`;
export function readHistory(hub: string, now: number): LoadHistory {
  if (cache?.key === hub) return pruneHistory(cache.data, now);
  let data: LoadHistory = {};
  try {
    const raw = window.sessionStorage.getItem(storageKey(hub));
    if (raw) data = JSON.parse(raw) as LoadHistory;
  } catch {
    /* unreadable or private mode: start empty */
  }
  cache = { key: hub, data };
  return pruneHistory(data, now);
}
export function writeHistory(hub: string, data: LoadHistory): void {
  cache = { key: hub, data };
  try {
    window.sessionStorage.setItem(storageKey(hub), JSON.stringify(data));
  } catch {
    /* private mode or full: the line lasts this page only */
  }
}
