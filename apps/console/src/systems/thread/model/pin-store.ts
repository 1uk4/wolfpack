import { useSyncExternalStore } from "react";

// Unified per-thread pin store (localStorage wp.pins.v2). Ported from components/thread/pin-store.ts (provenance c).
// One record per thread: { pins, expanded, dismissed }. checklist, decision and graph keep only the newest pin of their type;
// other kinds (work, kb, frame) pin many, capped at 50; `task` is one reserved pin. At most one pin is expanded.
// Unpinning dismisses: object kinds remember the rev/pinRev dismissed at, and only a newer rev, or pinned:true with a higher pinRev, revives them.
// On the first read with no wp.pins.v2 the old wp.pinned-views.v1 entries become owner pins and the old dismissed list is folded in.

export type PinKind = string;
export interface StoredPin {
  kind: PinKind;
  id: string;
  title?: string;
  pinnedBy: "owner" | "agent";
  /** Object revision the pin was made at (objects only). */
  rev?: number;
  /** The agent's explicit-pin count when pinned (objects only); gates revival of a dismissal. */
  pinRev?: number;
}
export type PinRef = { kind: string; id: string };
export type PinnedView = { kind: string; id: string; title?: string };
/** One object block of the transcript (oldest first): pinned false removes, true re-adds (higher pinRev), absent auto-pins. */
export interface SyncObject {
  type: string;
  id: string;
  rev: number;
  pinRev?: number;
  pinned?: boolean;
  title?: string;
}
interface Dismissal {
  rev: number;
  pinRev: number;
}
interface ThreadPins {
  pins: readonly StoredPin[];
  expanded: string | null;
  dismissed: Readonly<Record<string, Dismissal>>;
}

const PINS_KEY = "wp.pins.v2";
const VIEWS_KEY = "wp.pinned-views.v1";
const DISMISSED_KEY = "wp.pinned-checklist.dismissed.v1";
const PINS_MAX_MANY = 50;
const OBJECT_KINDS: readonly string[] = ["checklist", "decision", "graph"];
const EMPTY_PINS: readonly StoredPin[] = [];
const EMPTY_THREAD: ThreadPins = { pins: EMPTY_PINS, expanded: null, dismissed: {} };
const KEPT_FOREVER = Number.MAX_SAFE_INTEGER;
let state: Record<string, ThreadPins> | null = null;
const listeners = new Set<() => void>();

const refKey = (r: PinRef) => `${r.kind}:${r.id}`;
const normId = (kind: string, id: string) => (kind === "task" ? "task" : id);
const isObjectKind = (k: string) => OBJECT_KINDS.includes(k);

function cleanPin(x: unknown): StoredPin | null {
  if (!x || typeof x !== "object") return null;
  const p = x as Record<string, unknown>;
  if (typeof p.kind !== "string" || typeof p.id !== "string" || !p.kind || !p.id) return null;
  const out: StoredPin = { kind: p.kind, id: normId(p.kind, p.id), pinnedBy: p.pinnedBy === "agent" ? "agent" : "owner" };
  if (typeof p.title === "string") out.title = p.title;
  if (typeof p.rev === "number") out.rev = p.rev;
  if (typeof p.pinRev === "number") out.pinRev = p.pinRev;
  return out;
}

function parseStored(v: unknown): Record<string, ThreadPins> {
  const out: Record<string, ThreadPins> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [tid, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const pins = (Array.isArray(r.pins) ? r.pins : []).map(cleanPin).filter((p): p is StoredPin => p !== null);
    const dismissed: Record<string, Dismissal> = {};
    if (r.dismissed && typeof r.dismissed === "object") {
      for (const [k, d] of Object.entries(r.dismissed as Record<string, unknown>)) {
        const dd = d as Partial<Dismissal> | null;
        if (dd && typeof dd.rev === "number") dismissed[k] = { rev: dd.rev, pinRev: typeof dd.pinRev === "number" ? dd.pinRev : 0 };
      }
    }
    const expanded = typeof r.expanded === "string" && pins.some((p) => refKey(p) === r.expanded) ? r.expanded : null;
    if (pins.length || expanded || Object.keys(dismissed).length) out[tid] = { pins, expanded, dismissed };
  }
  return out;
}

/** Fold the old keys into a fresh state (first read only). Never writes or deletes. */
function migrateOld(): Record<string, ThreadPins> {
  const out: Record<string, ThreadPins> = {};
  const get = (tid: string): ThreadPins => out[tid] ?? { pins: [], expanded: null, dismissed: {} };
  try {
    const v: unknown = JSON.parse(localStorage.getItem(VIEWS_KEY) ?? "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [tid, list] of Object.entries(v as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        const pins = list
          .filter((d): d is PinnedView => !!d && typeof (d as PinnedView).kind === "string" && typeof (d as PinnedView).id === "string")
          .map((d): StoredPin =>
            typeof d.title === "string" ? { kind: d.kind, id: d.id, title: d.title, pinnedBy: "owner" } : { kind: d.kind, id: d.id, pinnedBy: "owner" },
          );
        if (pins.length) out[tid] = { ...get(tid), pins: pins.slice(-PINS_MAX_MANY) };
      }
    }
  } catch {
    /* unreadable: no views */
  }
  try {
    const v: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]");
    if (Array.isArray(v)) {
      for (const s of v) {
        if (typeof s !== "string") continue;
        let t: unknown;
        try {
          t = JSON.parse(s);
        } catch {
          continue;
        }
        if (!Array.isArray(t) || typeof t[0] !== "string" || typeof t[1] !== "string") continue;
        const key = /^(decision|graph):/.test(t[1]) ? t[1] : `checklist:${t[1]}`;
        const cur = get(t[0]);
        out[t[0]] = { ...cur, dismissed: { ...cur.dismissed, [key]: { rev: KEPT_FOREVER, pinRev: typeof t[2] === "number" ? t[2] : 0 } } };
      }
    }
  } catch {
    /* unreadable: no dismissals */
  }
  return out;
}

function readAll(): Record<string, ThreadPins> {
  if (state) return state;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(PINS_KEY);
  } catch {
    /* memory only */
  }
  if (stored === null) state = migrateOld();
  else {
    try {
      state = parseStored(JSON.parse(stored));
    } catch {
      state = {};
    }
  }
  return state;
}

function commit(next: Record<string, ThreadPins>) {
  state = next;
  try {
    localStorage.setItem(PINS_KEY, JSON.stringify(next));
  } catch {
    /* memory only */
  }
  for (const l of listeners) l();
}

function updateThread(threadId: string, fn: (t: ThreadPins) => ThreadPins) {
  const all = readAll();
  const cur = all[threadId] ?? EMPTY_THREAD;
  const next = fn(cur);
  if (next === cur || JSON.stringify(next) === JSON.stringify(cur)) return;
  const { [threadId]: _drop, ...rest } = all;
  commit(next.pins.length || next.expanded || Object.keys(next.dismissed).length ? { ...rest, [threadId]: next } : rest);
}

function withPin(t: ThreadPins, p: StoredPin): ThreadPins {
  const pin: StoredPin = { ...p, id: normId(p.kind, p.id) };
  const key = refKey(pin);
  const { [key]: _cleared, ...dismissed } = t.dismissed;
  let pins: StoredPin[];
  if (t.pins.some((x) => refKey(x) === key)) {
    pins = t.pins.map((x) => (refKey(x) === key ? { ...pin, ...(pin.title || !x.title ? {} : { title: x.title }) } : x));
  } else {
    const single = isObjectKind(pin.kind) || pin.kind === "task";
    pins = [...(single ? t.pins.filter((x) => x.kind !== pin.kind) : t.pins), pin];
    if (!single) {
      const many = pins.filter((x) => !isObjectKind(x.kind) && x.kind !== "task");
      const drop = new Set(many.slice(0, Math.max(0, many.length - PINS_MAX_MANY)).map(refKey));
      if (drop.size) pins = pins.filter((x) => !drop.has(refKey(x)));
    }
  }
  const expanded = t.expanded !== null && pins.some((x) => refKey(x) === t.expanded) ? t.expanded : null;
  return { pins, expanded, dismissed };
}

function withoutPin(t: ThreadPins, ref: PinRef, dismissing: boolean): ThreadPins {
  const key = refKey({ kind: ref.kind, id: normId(ref.kind, ref.id) });
  const old = t.pins.find((x) => refKey(x) === key);
  if (!old) return t;
  const dismissed =
    dismissing && (isObjectKind(old.kind) || old.kind === "frame") ? { ...t.dismissed, [key]: { rev: old.rev ?? 0, pinRev: old.pinRev ?? 0 } } : t.dismissed;
  return { pins: t.pins.filter((x) => x !== old), expanded: t.expanded === key ? null : t.expanded, dismissed };
}

/** Pin `p` (an explicit pin re-adds a dismissed one). Object kinds replace the thread's older pin of that kind. */
export function pin(threadId: string, p: StoredPin): void {
  updateThread(threadId, (t) => withPin(t, p));
}

/** Dismiss: remove the pin; object kinds remember the rev dismissed at so auto-pins don't revive it. */
export function unpin(threadId: string, ref: PinRef): void {
  updateThread(threadId, (t) => withoutPin(t, ref, true));
}

export function listPins(threadId: string): readonly StoredPin[] {
  return readAll()[threadId]?.pins ?? EMPTY_PINS;
}

/** `${kind}:${id}` of the thread's expanded pin, or null. */
export function getExpanded(threadId: string): string | null {
  return readAll()[threadId]?.expanded ?? null;
}

/** Expand `ref` (collapsing any other) or, with null, collapse. A ref that is not pinned is ignored. */
export function setExpanded(threadId: string, ref: PinRef | null): void {
  updateThread(threadId, (t) => {
    if (ref === null) return t.expanded === null ? t : { ...t, expanded: null };
    const key = refKey({ kind: ref.kind, id: normId(ref.kind, ref.id) });
    return t.pins.some((x) => refKey(x) === key) ? { ...t, expanded: key } : t;
  });
}

/** Apply the transcript's object blocks (oldest first). Idempotent. */
export function syncObjectPins(threadId: string, objects: readonly SyncObject[]): void {
  updateThread(threadId, (start) => {
    let t = start;
    const newest = new Map<string, SyncObject>();
    for (const o of objects) {
      if (!isObjectKind(o.type)) continue;
      if (o.pinned === false) {
        t = withoutPin(t, { kind: o.type, id: o.id }, false);
        if (newest.get(o.type)?.id === o.id) newest.delete(o.type);
      } else newest.set(o.type, o);
    }
    for (const o of newest.values()) {
      const key = refKey({ kind: o.type, id: o.id });
      const d = t.dismissed[key];
      const pinRev = o.pinRev ?? 0;
      if (d && !(o.rev > d.rev || (o.pinned === true && pinRev > d.pinRev))) continue;
      const existing = t.pins.find((x) => refKey(x) === key);
      const title = o.title ?? existing?.title;
      t = withPin(t, {
        kind: o.type,
        id: o.id,
        pinnedBy: existing?.pinnedBy ?? "agent",
        rev: o.rev,
        ...(pinRev ? { pinRev } : {}),
        ...(title ? { title } : {}),
      });
    }
    return t;
  });
}

/** Frames the wolf showed with show_view (oldest first). A new one pins once; an owner's unpin holds until a newer rev arrives. Idempotent on replay. */
export function syncFramePins(threadId: string, frames: readonly { id: string; rev: number; title?: string | undefined }[]): void {
  updateThread(threadId, (start) => {
    let t = start;
    for (const f of frames) {
      const key = refKey({ kind: "frame", id: f.id });
      const d = t.dismissed[key];
      if (d && !(f.rev > d.rev)) continue;
      const existing = t.pins.find((x) => refKey(x) === key);
      if (existing && (existing.rev ?? 0) >= f.rev) continue;
      const title = f.title ?? existing?.title;
      t = withPin(t, { kind: "frame", id: f.id, pinnedBy: existing?.pinnedBy ?? "agent", rev: f.rev, ...(title ? { title } : {}) });
    }
    return t;
  });
}

/** The thread's pinned views (work, kb, frame and other viewer kinds) in pin order. */
export function getPinnedViews(threadId: string): readonly PinnedView[] {
  return listPins(threadId)
    .filter((p) => !isObjectKind(p.kind) && p.kind !== "task")
    .map((p): PinnedView => (p.title ? { kind: p.kind, id: p.id, title: p.title } : { kind: p.kind, id: p.id }));
}

/** Pin a viewer view with its title. */
export function pinView(threadId: string, d: PinnedView): void {
  if (isObjectKind(d.kind) || d.kind === "task") return;
  pin(threadId, { kind: d.kind, id: d.id, ...(d.title ? { title: d.title } : {}), pinnedBy: "owner" });
}

export function unpinView(threadId: string, d: PinRef): void {
  if (isObjectKind(d.kind) || d.kind === "task") return;
  unpin(threadId, d);
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== null && e.key !== PINS_KEY) return;
    state = null;
    for (const x of listeners) x();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", onStorage);
  };
}

export function useThreadPins(threadId: string): readonly StoredPin[] {
  return useSyncExternalStore(
    subscribe,
    () => listPins(threadId),
    () => EMPTY_PINS,
  );
}
export function useExpanded(threadId: string): string | null {
  return useSyncExternalStore(
    subscribe,
    () => getExpanded(threadId),
    () => null,
  );
}

/** Test hook: forget the in-memory pins (storage stays). */
export function resetPinStore(): void {
  state = null;
}
