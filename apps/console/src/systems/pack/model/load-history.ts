// The Pack panel's 5-minute load line (work-wolfpack-5wm3L66): kept in the browser only, one point per machine per workerd report.
import type { LoadMachine } from "./pack-load";

export interface LoadPoint {
  at: number;
  cpuPct: number;
  /** Absent when the machine reported no memory figure: the rings then keep the poll value. */
  memPct?: number;
  /** A 1 s stream point: kept in memory only, never written to sessionStorage. */
  live?: true;
}
export type LoadHistory = Record<string, LoadPoint[]>;
/** The line shows the last 5 min (`at` in ms); live points (about 1 s apart) are capped at 300 so a long-open tab stays small. */
export const HISTORY_MS = 5 * 60_000;
export const HISTORY_MAX = 300;
const trim = (pts: LoadPoint[]): LoadPoint[] => {
  const from = pts[pts.length - 1]!.at - HISTORY_MS;
  return pts.filter((p) => p.at >= from).slice(-HISTORY_MAX);
};

/** Add each online machine's load (CPU and RAM kept apart) once per report (same `at` = same report); drop machines no longer listed. Returns a new object. */
export function appendHistory(prev: LoadHistory, machines: LoadMachine[]): LoadHistory {
  const next: LoadHistory = {};
  for (const m of machines) {
    const old = prev[m.id] ?? [];
    // Same `at` as any point (polled or live) = same report. Live points can sit last, so compare with all of them and keep the order by `at`.
    if (!m.online || m.loadPct === undefined || m.at === undefined || old.some((p) => p.at === m.at)) {
      next[m.id] = old;
      continue;
    }
    const pt: LoadPoint = { at: m.at, cpuPct: m.cpuPct ?? m.loadPct, ...(m.memPct !== undefined && { memPct: m.memPct }) };
    const i = old.findIndex((p) => p.at > pt.at);
    next[m.id] = trim(i < 0 ? [...old, pt] : [...old.slice(0, i), pt, ...old.slice(i)]);
  }
  return next;
}

/** One live `presence.load` point (about 1 s apart) for a machine: skipped when it is not newer than the last point, so the 30 s poll and the stream never double up or go back. */
export function appendLive(prev: LoadHistory, machineId: string, point: LoadPoint): LoadHistory {
  const old = prev[machineId] ?? [];
  if (old.length && point.at <= old[old.length - 1]!.at) return prev;
  return { ...prev, [machineId]: trim([...old, point]) };
}

/** The newest stream point when it is newer than the poll report `m.at`; otherwise undefined (old hub, no stream: the rings keep the poll values). */
export function newerPoint(pts: LoadPoint[] | undefined, pollAt: number | undefined): LoadPoint | undefined {
  const last = pts?.[pts.length - 1];
  return last && last.at > (pollAt ?? 0) ? last : undefined;
}

export function pruneHistory(h: LoadHistory, now: number): LoadHistory {
  const out: LoadHistory = {};
  for (const [id, pts] of Object.entries(h)) out[id] = pts.filter((p) => p.at >= now - HISTORY_MS);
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
    (pts) =>
      Array.isArray(pts) &&
      pts.every(
        (p) =>
          typeof p === "object" &&
          p !== null &&
          typeof p.at === "number" &&
          typeof p.cpuPct === "number" &&
          (p.memPct === undefined || typeof p.memPct === "number"),
      ),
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
  persist(data);
  for (const l of listeners) l();
}
/** Only polled points are written to sessionStorage; the 1 s live points (marked `live`) stay in memory, so storage stays small. */
function persist(data: LoadHistory): void {
  const polled: LoadHistory = {};
  for (const [id, pts] of Object.entries(data)) polled[id] = pts.filter((p) => !p.live);
  try {
    window.sessionStorage.setItem(storageKey(cache?.key ?? hubOrigin()), JSON.stringify(polled));
  } catch {
    /* private mode or full: the line lasts this page only */
  }
}
/** Add one live `presence.load` point to the shared store (memory only). Stale points (not newer than the last) are skipped; announces only when one was added. */
export function recordLive(machineId: string, point: LoadPoint): void {
  const prev = getHistory();
  const next = appendLive(prev, machineId, { ...point, live: true });
  if (next === prev) return;
  cache = { key: hubOrigin(), data: next };
  for (const l of listeners) l();
}
/** Test only: forget the in-memory copy, as a page reload does. */
export function resetHistoryForTests(): void {
  cache = undefined;
  listeners.clear();
}
