import type { Health } from "./types.js";

export interface HealthFacts {
  /** The base (home) worktree: only dirty and unknown apply. */
  isBase: boolean;
  /** Git failed, detached HEAD or missing base. */
  unknownReason?: string;
  dirty: boolean;
  /** undefined for the base worktree. */
  merged?: boolean;
  hasOwner: boolean;
  liveOwner: boolean;
  /** ms epoch of the latest of: HEAD commit, worktree gitdir creation or change, tracker event. Unknown activity is never stale. */
  lastActivity?: number;
  /** The worktree status was read within the recheck window; a stale "clean" never marks a worktree safe to delete. Default true. */
  statusFresh?: boolean;
  /** Ignored files outside the default build/cache list exist (.env, local DBs): never safe to delete. */
  ignoredFiles?: boolean;
  /** Minimum idle time before a worktree can be safe to delete (default 1 h): a brand-new worktree has ahead 0 and would read as merged. */
  graceMs?: number;
  now: number;
  staleDays: number;
}

export function assessHealth(f: HealthFacts): Health {
  const h: Health = { stale: false, unmerged: false, dirty: false, orphan: false, unknown: false, live: f.liveOwner, safeToDelete: false, reasons: [] };
  if (f.unknownReason) return { ...h, unknown: true, reasons: [f.unknownReason] };
  if (f.dirty) {
    h.dirty = true;
    h.reasons.push("uncommitted changes");
  }
  if (f.isBase) return h;
  if (!f.hasOwner) {
    h.orphan = true;
    h.reasons.push("no thread or sub-agent owns this worktree");
  }
  if (f.merged !== true) {
    h.unmerged = true;
    h.reasons.push("not merged into its base");
  }
  if (f.liveOwner) h.reasons.push("a live thread works here");
  if (f.statusFresh === false) h.reasons.push("status not rechecked recently");
  const idleMs = f.lastActivity === undefined ? 0 : f.now - f.lastActivity;
  const graceMs = f.graceMs ?? 3_600_000;
  if (f.ignoredFiles) h.reasons.push("ignored files present");
  if (f.merged === true && idleMs < graceMs) h.reasons.push("too new to delete");
  if (f.merged === true && !f.dirty && !f.liveOwner && f.statusFresh !== false && idleMs >= graceMs && !f.ignoredFiles) {
    h.safeToDelete = true;
    h.reasons.push("safe to delete: merged, clean, no live thread");
  }
  if (!f.liveOwner && !f.dirty && idleMs > f.staleDays * 86_400_000) {
    h.stale = true;
    h.reasons.push(`idle for more than ${f.staleDays} days with no live thread`);
  }
  return h;
}
