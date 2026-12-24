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

// One external store for every mount (useSyncExternalStore), keyed by hub origin: the line survives folding the panel and navigating; sessionStorage carries it over a reload.
const storageKey = (hub: string) => `wolfpack:pack-load-history:${hub}`;
const hubOrigin = (): string => (typeof window === "undefined" ? "" : (window.location?.origin ?? ""));
let cache: { key: string; data: LoadHistory } | undefined;
const listeners = new Set<() => void>();

function validHistory(v: unknown): v is LoadHistory {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  return Object.values(v).every(
    (pts) => Array.isArray(pts) && pts.every((p) => typeof p === "object" && p !== null && typeof p.at === "number" && typeof p.pct === "number"),
  );
}
function load(key: string): LoadHistory {
  try {
    if (typeof window === "undefined") return {};
    const raw = window.sessionStorage.getItem(storageKey(key));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return validHistory(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
/** The current hub's history. The same object until a write changes it. */
export function getHistory(): LoadHistory {
  const key = hubOrigin();
  if (cache?.key !== key) cache = { key, data: load(key) };
  return cache.data;
}
export function subscribeHistory(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}
/** Add one poll result. Several mounts may pass the same result: the sample time dedupes it, and nothing is written or announced when no point was added. */
export function recordHistory(machines: LoadMachine[], now: number): void {
  const prev = getHistory();
  const appended = appendHistory(prev, machines);
  const changed = Object.keys(appended).some((id) => appended[id] !== prev[id] && appended[id]!.length !== prev[id]?.length);
  if (!changed) return;
  const data = pruneHistory(appended, now);
  cache = { key: hubOrigin(), data };
  try {
    window.sessionStorage.setItem(storageKey(cache.key), JSON.stringify(data));
  } catch {
    /* private mode or full: the line lasts this page only */
  }
  for (const l of listeners) l();
}
/** Test only: forget the in-memory copy, as a page reload does. */
export function resetHistoryForTests(): void {
  cache = undefined;
  listeners.clear();
}
