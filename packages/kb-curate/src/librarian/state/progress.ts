/**
 * progress — what the sweep is working on right now, for `wolfpack-kb status`.
 * A den-local file written when an item starts and removed when it ends.
 */
import { writeStateExclusive, removeState, readState, listState, statState } from "./curator-state.js";
import { join } from "node:path";
import type { KbRoots } from "@wolfpack/kb-store/shared";

export interface CurrentItem {
  from: string;
  denTopicId: string;
  /** Epoch ms the item started. */
  startedAt: number;
  /** Route decision once known, e.g. "merge → kb-x (12000 chars)". */
  route?: string;
}

const currentFile = (roots: KbRoots) => join(roots.denLocal, "sweep-current.json");

export function writeCurrent(roots: KbRoots, item: CurrentItem): void {
  // The progress file is advisory: a failure here (disk full, permissions) is logged and never fails the item being swept.
  try {
    writeStateExclusive(currentFile(roots), JSON.stringify(item));
  } catch (e) {
    console.warn(`sweep: could not write the progress file: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function clearCurrent(roots: KbRoots): void {
  try {
    removeState(currentFile(roots));
  } catch {
    /* already gone */
  }
}

export function readCurrent(roots: KbRoots): CurrentItem | null {
  try {
    return JSON.parse(readState(currentFile(roots)) ?? "");
  } catch {
    return null;
  }
}

/** The longest-waiting inbox contribution (by arrival time on this host). */
export function oldestInbox(roots: KbRoots): { wolf: string; file: string; ageMs: number } | null {
  const inbox = join(roots.opsRoot, "inbox");
  let oldest: { wolf: string; file: string; ageMs: number } | null = null;
  for (const wolf of listState(inbox, { dirsOnly: true })) {
    for (const file of listState(join(inbox, wolf)).filter((f) => f.endsWith(".md"))) {
      const st = statState(join(inbox, wolf, file));
      if (!st) continue; // gone since the listing
      const ageMs = Date.now() - st.mtimeMs;
      if (!oldest || ageMs > oldest.ageMs) oldest = { wolf, file, ageMs };
    }
  }
  return oldest;
}

/** "45s", "12m 5s", "3h 2m". */
export function formatAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
