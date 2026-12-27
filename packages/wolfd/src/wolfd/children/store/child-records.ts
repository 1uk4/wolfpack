/** Lookups over the child records: queue position, names, active state and the writer holding a worktree. */
import type { ChildRecord } from "./subagent-store.js";

/** 1-based place in the queue. */
export function positionOf(records: readonly ChildRecord[], r: ChildRecord): number {
  return 1 + records.filter((o) => o.state === "queued" && (o.queuedSeq ?? 0) < (r.queuedSeq ?? 0)).length;
}

export function byName(records: readonly ChildRecord[], parentId: string, name: string): ChildRecord | undefined {
  return records.find((r) => r.parentThreadId === parentId && r.name === name);
}

export function uniqueName(records: readonly ChildRecord[], parentId: string, base: string): string {
  const taken = new Set(records.filter((r) => r.parentThreadId === parentId).map((r) => r.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

export function isActive(rec: ChildRecord): boolean {
  return rec.state === "running" || rec.state === "queued" || rec.state === "waiting";
}

/** The conflict worker for `rec`'s branch that is still active (queued, running or waiting), if any. */
export function activeResolver(records: readonly ChildRecord[], rec: ChildRecord): ChildRecord | undefined {
  return records.find((r) => r.resolves === rec.id && isActive(r));
}

export function holderName(records: readonly ChildRecord[], id: string): string {
  const rec = records.find((r) => r.id === id);
  return rec ? `sub-agent "${rec.name}"` : `sub-agent ${id}`;
}
