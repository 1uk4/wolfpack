import { useMemo, useSyncExternalStore } from "react";
import { viewKey, type ViewDescriptor } from "./view-descriptor";

/**
 * Per-thread viewer state (the stack of opened views and whether the panel is open), persisted in localStorage under
 * `wolfpack:viewer:<wolf>:<threadId>` with a small write debounce. Module-level map + useSyncExternalStore, like pin-store.
 */
export interface ViewerState {
  /** The active pane's back stack (the only pane on a thread page). */
  stack: readonly ViewDescriptor[];
  open: boolean;
  /** Every pane's stack, left to right; present only while there are two or more. */
  panes?: readonly (readonly ViewDescriptor[])[];
  /** Index of the active pane in `panes`. */
  active?: number;
}

const VIEWER_DEBOUNCE_MS = 200;
const VIEWER_MAX_DEPTH = 50;
export const VIEWER_MAX_PANES = 3;
export const viewerKey = (wolf: string, threadId: string) => `wolfpack:viewer:${wolf}:${threadId}`;

const EMPTY: ViewerState = { stack: [], open: false };
const states = new Map<string, ViewerState>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : (window.localStorage ?? null);
  } catch {
    return null;
  }
}

function parse(raw: string | null): ViewerState {
  if (!raw) return EMPTY;
  try {
    const v = JSON.parse(raw) as { stack?: unknown; open?: unknown; panes?: unknown; active?: unknown };
    if (!Array.isArray(v.stack)) return EMPTY;
    const clean = (list: unknown[]): ViewDescriptor[] =>
      list
        .filter((d): d is ViewDescriptor => !!d && typeof (d as ViewDescriptor).kind === "string" && typeof (d as ViewDescriptor).id === "string")
        .map((d) => ({
          kind: d.kind,
          id: d.id,
          ...(typeof d.title === "string" ? { title: d.title } : {}),
          ...(typeof d.wolf === "string" ? { wolf: d.wolf } : {}),
          ...(typeof d.rev === "number" ? { rev: d.rev } : {}),
        }))
        .slice(-VIEWER_MAX_DEPTH);
    const stack = clean(v.stack as unknown[]);
    if (Array.isArray(v.panes) && v.panes.length > 1) {
      const panes = (v.panes as unknown[])
        .filter(Array.isArray)
        .map((p) => clean(p as unknown[]))
        .filter((p) => p.length > 0)
        .slice(-VIEWER_MAX_PANES);
      if (panes.length > 1) return build(panes, typeof v.active === "number" ? v.active : panes.length - 1, v.open === true);
    }
    return { stack, open: v.open === true && stack.length > 0 };
  } catch {
    return EMPTY;
  }
}

/** Restores from storage on the first read of a key. */
export function getViewerState(wolf: string, threadId: string): ViewerState {
  const key = viewerKey(wolf, threadId);
  let s = states.get(key);
  if (!s) {
    let raw: string | null = null;
    try {
      raw = storage()?.getItem(key) ?? null;
    } catch {
      /* storage unavailable (private mode, denied): start empty and keep the state in memory */
    }
    s = parse(raw);
    states.set(key, s);
  }
  return s;
}

function write(key: string) {
  timers.delete(key);
  try {
    const s = states.get(key);
    const st = storage();
    if (!st || !s) return;
    if (s.stack.length === 0) st.removeItem(key);
    else st.setItem(key, JSON.stringify(s));
  } catch {
    /* best effort */
  }
}

/** Writes every pending state now (pagehide, tests). */
export function flushViewer() {
  for (const [key, t] of [...timers]) {
    clearTimeout(t);
    write(key);
  }
}

/** The view the owner most recently opened/changed in ANY thread's panel (null once closed). Read by owner presence (components/shell/use-owner-presence.ts). */
let latestShown: ViewDescriptor | null = null;
export const getLatestShownView = (): ViewDescriptor | null => latestShown;

let hooked = false;
function set(wolf: string, threadId: string, next: ViewerState) {
  const key = viewerKey(wolf, threadId);
  states.set(key, next);
  latestShown = next.open && next.stack.length > 0 ? next.stack[next.stack.length - 1]! : null;
  const t = timers.get(key);
  if (t) clearTimeout(t);
  timers.set(
    key,
    setTimeout(() => write(key), VIEWER_DEBOUNCE_MS),
  );
  if (!hooked && typeof window !== "undefined" && typeof window.addEventListener === "function") {
    hooked = true;
    window.addEventListener("pagehide", flushViewer);
  }
  for (const l of listeners) l();
}

const cap = (stack: readonly ViewDescriptor[]) => (stack.length > VIEWER_MAX_DEPTH ? stack.slice(-VIEWER_MAX_DEPTH) : stack);
const topIs = (stack: readonly ViewDescriptor[], d: ViewDescriptor) => stack.length > 0 && viewKey(stack[stack.length - 1]!) === viewKey(d);
const paneList = (s: ViewerState): readonly (readonly ViewDescriptor[])[] => s.panes ?? [s.stack];
const activeOf = (s: ViewerState): number => s.active ?? 0;

/** Normal form: empty panes drop out (when more than one), one pane has no `panes`/`active`, `stack` mirrors the active pane. */
function build(panes: readonly (readonly ViewDescriptor[])[], active: number, open: boolean): ViewerState {
  let kept = panes;
  let act = Math.min(Math.max(active, 0), panes.length - 1);
  if (panes.length > 1) {
    kept = panes.filter((p) => p.length > 0);
    if (kept.length === 0) return EMPTY;
    const before = panes.slice(0, act).filter((p) => p.length === 0).length;
    act = panes[act]!.length === 0 ? Math.min(act - before, kept.length - 1) : act - before;
  }
  const stack = kept[act] ?? [];
  const isOpen = open && stack.length > 0;
  return kept.length > 1 ? { stack, open: isOpen, panes: kept, active: act } : { stack, open: isOpen };
}

/** Applies `fn` to one pane's stack (default: the active one). */
function editPane(
  wolf: string,
  threadId: string,
  pane: number | undefined,
  open: boolean | undefined,
  fn: (stack: readonly ViewDescriptor[]) => readonly ViewDescriptor[],
) {
  const s = getViewerState(wolf, threadId);
  const p = pane ?? activeOf(s);
  const list = paneList(s);
  if (p < 0 || p >= list.length) return;
  const next = fn(list[p]!);
  if (next === list[p] && open === undefined) return;
  set(
    wolf,
    threadId,
    build(
      list.map((x, i) => (i === p ? next : x)),
      pane !== undefined && pane !== activeOf(s) ? activeOf(s) : p,
      open ?? s.open,
    ),
  );
}

/** Replace the active pane's top-level content by pushing onto its back stack, and open; no duplicate when its top is already this view. */
export function openView(wolf: string, threadId: string, d: ViewDescriptor) {
  editPane(wolf, threadId, undefined, true, (st) => (topIs(st, d) ? st : cap([...st, d])));
}

/** Open `d` in a new pane (at most VIEWER_MAX_PANES; the oldest drops) and make it active. */
export function openViewInNewPane(wolf: string, threadId: string, d: ViewDescriptor) {
  const s = getViewerState(wolf, threadId);
  const base = s.stack.length === 0 ? [] : paneList(s);
  const panes = [...base, [d]].slice(-VIEWER_MAX_PANES);
  set(wolf, threadId, build(panes, panes.length - 1, true));
}

/** Makes pane `index` the active one. */
export function setActivePane(wolf: string, threadId: string, index: number) {
  const s = getViewerState(wolf, threadId);
  const list = paneList(s);
  if (index < 0 || index >= list.length || index === activeOf(s)) return;
  set(wolf, threadId, build(list, index, s.open));
}

/** Removes one pane; the last one closing empties the viewer. */
export function closePane(wolf: string, threadId: string, index: number) {
  editPane(wolf, threadId, index, undefined, () => []);
}

/** A newer show_view rev for a view already in the stack: replaces that entry in place (same key) so its renderer refetches. No-op when absent or the rev is unchanged. */
export function refreshView(wolf: string, threadId: string, d: ViewDescriptor) {
  const s = getViewerState(wolf, threadId);
  const k = viewKey(d);
  const list = paneList(s);
  if (!list.some((st) => st.some((x) => viewKey(x) === k && x.rev !== d.rev))) return;
  set(
    wolf,
    threadId,
    build(
      list.map((st) => st.map((x) => (viewKey(x) === k ? d : x))),
      activeOf(s),
      s.open,
    ),
  );
}

/** Push without changing open (onto `pane`, default the active one). A duplicate of the top is ignored. */
export function pushView(wolf: string, threadId: string, d: ViewDescriptor, pane?: number) {
  editPane(wolf, threadId, pane, undefined, (st) => (topIs(st, d) ? st : cap([...st, d])));
}

/** Pop the top of a pane (default the active one); an emptied pane closes. */
export function backView(wolf: string, threadId: string, pane?: number) {
  editPane(wolf, threadId, pane, undefined, (st) => (st.length === 0 ? st : st.slice(0, -1)));
}

/** Hide the panel but keep the stacks. */
export function closeViewer(wolf: string, threadId: string) {
  const s = getViewerState(wolf, threadId);
  if (!s.open) return;
  set(wolf, threadId, { ...s, open: false });
}

/** Replace the whole state (used by the URL sync's load-time merge). */
export function setViewerState(wolf: string, threadId: string, next: ViewerState) {
  set(wolf, threadId, next);
}

export function clearViewer(wolf: string, threadId: string) {
  set(wolf, threadId, EMPTY);
}

/** Test hook: forget the in-memory state (storage is left as is). */
export function resetViewerCache() {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  states.clear();
}

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}

export function useViewer(wolf: string, threadId: string) {
  const state = useSyncExternalStore(
    subscribe,
    () => getViewerState(wolf, threadId),
    () => EMPTY,
  );
  const actions = useMemo(
    () => ({
      openView: (d: ViewDescriptor) => openView(wolf, threadId, d),
      openViewInNewPane: (d: ViewDescriptor) => openViewInNewPane(wolf, threadId, d),
      setActivePane: (i: number) => setActivePane(wolf, threadId, i),
      closePane: (i: number) => closePane(wolf, threadId, i),
      pushView: (d: ViewDescriptor, pane?: number) => pushView(wolf, threadId, d, pane),
      backView: (pane?: number) => backView(wolf, threadId, pane),
      closeViewer: () => closeViewer(wolf, threadId),
      clearViewer: () => clearViewer(wolf, threadId),
    }),
    [wolf, threadId],
  );
  return { ...state, ...actions };
}
