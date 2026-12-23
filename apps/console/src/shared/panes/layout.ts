/** Pane layout model (work-wolfpack-Ppv7QWl): an ordered pane list and pure operations on it. No rendering, no browser APIs. */

/** How many panes the console shows at once. Raising it needs no rewrite: every operation works on the list. */
export const MAX_PANES = 2;
export const RATIO_MIN = 0.15;
export const RATIO_MAX = 0.85;
export const HISTORY_LIMIT = 50;

export interface PaneState {
  /** Stable in-memory identity (not in the URL): the host keys the pane by it, so a swap moves the view instead of remounting it. */
  id: string;
  /** A hash route such as "/work?id=x". */
  route: string;
  /** Routes this pane showed before, oldest first. Not in the URL. */
  history: string[];
}

export interface Layout {
  v: 1;
  /** 1..MAX_PANES panes, left to right. */
  panes: PaneState[];
  /** Share of the width of the first pane, clamped to RATIO_MIN..RATIO_MAX. */
  ratio: number;
  /** Index of the full-screen pane, or null. */
  full: number | null;
  /** Index of the focused pane (the visible one on a phone). */
  focus: number;
}

let paneSeq = 0;
/** A fresh pane id. */
export function newPaneId(): string {
  paneSeq += 1;
  return `p${paneSeq}`;
}

/** A pane showing `route` with no history and a new id. */
export function freshPane(route: string): PaneState {
  return { id: newPaneId(), route, history: [] };
}

export function clampRatio(r: number): number {
  if (!Number.isFinite(r)) return 0.5;
  return Math.min(RATIO_MAX, Math.max(RATIO_MIN, r));
}

/** One pane, full screen, showing `route`. */
export function singlePane(route: string): Layout {
  return { v: 1, panes: [freshPane(route)], ratio: 0.5, full: 0, focus: 0 };
}

function inRange(l: Layout, i: number): boolean {
  return Number.isInteger(i) && i >= 0 && i < l.panes.length;
}

function pushed(p: PaneState, route: string): PaneState {
  if (p.route === route) return p;
  return { id: p.id, route, history: [...p.history, p.route].slice(-HISTORY_LIMIT) };
}

/** Shows `route` in pane `i`, keeping the old route for back. */
export function navigateInPane(l: Layout, i: number, route: string): Layout {
  if (!inRange(l, i)) return l;
  return { ...l, panes: l.panes.map((p, k) => (k === i ? pushed(p, route) : p)) };
}

/** A link clicked in pane `from` opens in the other pane (a new pane right of it when below the cap). The target is focused; a full-screen layout follows it. */
export function openInOther(l: Layout, from: number, route: string): Layout {
  if (!inRange(l, from)) return l;
  if (l.panes.length < MAX_PANES) {
    const target = from + 1;
    const panes = [...l.panes.slice(0, target), freshPane(route), ...l.panes.slice(target)];
    return { ...l, panes, focus: target, full: l.full === null ? null : target };
  }
  const target = (from + 1) % l.panes.length;
  const panes = l.panes.map((p, k) => (k === target ? pushed(p, route) : p));
  return { ...l, panes, focus: target, full: l.full === null ? null : target };
}

/** A route dropped on the main area (work-wolfpack-FG9xqgp). Below the cap the new pane goes on `side` with the first pane's share `ratio`; at the cap the pane on that side shows the route (back history kept). Leaves full screen, focuses the target. */
export function openAt(l: Layout, side: "left" | "right", route: string, ratio = 0.5): Layout {
  if (l.panes.length < MAX_PANES) {
    const at = side === "left" ? 0 : l.panes.length;
    const panes = [...l.panes.slice(0, at), freshPane(route), ...l.panes.slice(at)];
    return { ...l, panes, focus: at, full: null, ratio: clampRatio(ratio) };
  }
  const i = side === "left" ? 0 : l.panes.length - 1;
  return { ...navigateInPane(l, i, route), focus: i, full: null };
}

/** Pane `i` goes back one route. No-op without history. */
export function backInPane(l: Layout, i: number): Layout {
  if (!inRange(l, i)) return l;
  const p = l.panes[i];
  if (!p) return l;
  const route = p.history[p.history.length - 1];
  if (route === undefined) return l;
  return { ...l, panes: l.panes.map((q, k) => (k === i ? { id: p.id, route, history: p.history.slice(0, -1) } : q)) };
}

/** Closes pane `i`. The last pane cannot be closed. */
export function closePane(l: Layout, i: number): Layout {
  if (!inRange(l, i) || l.panes.length < 2) return l;
  const panes = l.panes.filter((_, k) => k !== i);
  const shift = (x: number) => (x > i ? x - 1 : x);
  const focus = l.focus === i ? Math.min(i, panes.length - 1) : shift(l.focus);
  const full = l.full === null || l.full === i ? null : shift(l.full);
  return { ...l, panes, focus, full };
}

/** Swaps panes `a` and `b`; focus and full-screen follow their panes. */
export function swapPanes(l: Layout, a: number, b: number): Layout {
  if (!inRange(l, a) || !inRange(l, b) || a === b) return l;
  const panes = l.panes.slice();
  const pa = panes[a];
  const pb = panes[b];
  if (!pa || !pb) return l;
  panes[a] = pb;
  panes[b] = pa;
  const m = (x: number) => (x === a ? b : x === b ? a : x);
  return { ...l, panes, focus: m(l.focus), full: l.full === null ? null : m(l.full), ratio: clampRatio(1 - l.ratio) };
}

/** Full-screens pane `i` (and focuses it), or leaves full screen with null. */
export function setFull(l: Layout, i: number | null): Layout {
  if (i === null) return { ...l, full: null };
  if (!inRange(l, i)) return l;
  return { ...l, full: i, focus: i };
}

export function setRatio(l: Layout, ratio: number): Layout {
  return { ...l, ratio: clampRatio(ratio) };
}

export function focusPane(l: Layout, i: number): Layout {
  return inRange(l, i) ? { ...l, focus: i } : l;
}
