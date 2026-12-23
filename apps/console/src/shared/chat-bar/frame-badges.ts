"use client";

/**
 * The frames a thread's wolf has shown with show_view, as the bar's tree and header list them (the eye's count). Display-only: the frames are
 * the ones the thread page recorded in localStorage (`wolfpack:frames:<threadId>`, newest 50), minus the ones the owner dismissed
 * (`wolfpack:frame-dismissed:<threadId>:<objectId>`). Recording them from a transcript and opening one are the frame pane's job.
 *
 * F17e: frame pane. Until the viewer's frame pane is ported nothing records frames here and `openFrame` has no pane to open, so the eye
 * count is whatever an earlier console stored, and opening a frame from the bar is not available.
 */
import { useMemo, useSyncExternalStore } from "react";

export interface FrameBadge {
  objectId: string;
  /** The path of the frame inside the wolf's frames dir. */
  path: string;
  /** Chip text: the first two words of the title, at most 16 characters. */
  label: string;
  fullTitle: string;
}

const listeners = new Set<() => void>();
let version = 0;
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};
/** The frame pane calls this after it records or dismisses a frame, so every badge list re-reads. */
export function frameBadgesChanged(): void {
  version++;
  listeners.forEach((l) => l());
}

const framesKey = (threadId: string) => `wolfpack:frames:${threadId}`;
const dismissedKey = (threadId: string, objectId: string) => `wolfpack:frame-dismissed:${threadId}:${objectId}`;

function safePath(p: string): boolean {
  return !p.startsWith("/") && !p.includes("\\") && !p.includes("\0") && /\.html$/i.test(p) && !p.split("/").includes("..");
}

function shortTitle(title: string): string {
  const two = title
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .join(" ")
    .replace(/[\s.,;:!?\-\u2013\u2014\u2026]+$/, "");
  const chars = Array.from(two);
  return chars.length > 16 ? `${chars.slice(0, 15).join("")}\u2026` : two;
}

function read(threadId: string): FrameBadge[] {
  let raw: unknown;
  try {
    raw = JSON.parse(window.localStorage.getItem(framesKey(threadId)) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: FrameBadge[] = [];
  for (const f of raw as Array<Record<string, unknown> | null>) {
    if (!f || typeof f.objectId !== "string" || typeof f.path !== "string" || !safePath(f.path)) continue;
    try {
      if (window.localStorage.getItem(dismissedKey(threadId, f.objectId)) === "1") continue;
    } catch {
      /* not dismissed */
    }
    const full = (typeof f.title === "string" && f.title.trim()) || (f.path.split("/").pop() ?? f.path).replace(/\.html$/i, "");
    out.push({ objectId: f.objectId, path: f.path, label: shortTitle(full), fullTitle: full });
  }
  return out;
}

/** The thread's visible badges, read now (not a hook). */
export const readFrameBadges = read;

export interface FrameRecord {
  objectId: string;
  path: string;
  title?: string | undefined;
  rev?: number | undefined;
}
/** Records a frame the wolf showed with show_view (TH-20.6): upserted by objectId, a lower rev never replaces a higher one, newest 50 kept. */
export function recordFrame(threadId: string, f: FrameRecord): void {
  if (!safePath(f.path)) return;
  let stored: FrameRecord[] = [];
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(framesKey(threadId)) ?? "[]");
    if (Array.isArray(raw))
      stored = (raw as Array<Record<string, unknown> | null>).filter(
        (x): x is Record<string, unknown> => !!x && typeof x.objectId === "string" && typeof x.path === "string" && safePath(x.path),
      ) as unknown as FrameRecord[];
  } catch {
    stored = [];
  }
  const prev = stored.find((x) => x.objectId === f.objectId);
  if (prev && (prev.rev ?? 0) > (f.rev ?? 0)) return;
  const next: FrameRecord = { objectId: f.objectId, path: f.path, ...(f.title ? { title: f.title } : {}), ...(f.rev !== undefined ? { rev: f.rev } : {}) };
  if (prev && JSON.stringify(prev) === JSON.stringify(next)) return;
  const all = prev ? stored.map((x) => (x.objectId === f.objectId ? next : x)) : [...stored, next];
  const kept = all.slice(-50);
  try {
    for (const x of all.slice(0, all.length - kept.length)) window.localStorage.removeItem(dismissedKey(threadId, x.objectId));
    window.localStorage.setItem(framesKey(threadId), JSON.stringify(kept));
  } catch {
    /* best effort */
  }
  frameBadgesChanged();
}

/** The thread's visible frame badges, in the order the frames first appeared. Empty on the server and the first client render. */
export function useFrameBadges(_wolf: string, threadId: string): FrameBadge[] {
  const v = useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  );
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- `v` is the change counter
  return useMemo(() => (mounted ? read(threadId) : []), [threadId, v, mounted]);
}
