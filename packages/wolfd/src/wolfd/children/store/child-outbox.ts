/** Delivery bookkeeping for the sub-agent manager: outbox entries with exactly-once ids, stale-notice pruning and retry timers. */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { subAgentHead } from "@wolfpack/engine/notices/injected-text.js";
import type { ChildRecord } from "./subagent-store.js";

/** Numbers and ids the entries of the children's outboxes. */
export class Outbox {
  private seq = 0;

  constructor(records: readonly ChildRecord[]) {
    for (const r of records) for (const d of r.outbox) this.seq = Math.max(this.seq, d.n);
  }

  /** Queue `text` for the parent of `rec`. The id must be unique across restarts (the counter restarts from the outbox): the parent-side check is by id. */
  add(rec: ChildRecord, text: string): void {
    rec.outbox.push({ n: ++this.seq, id: `${rec.id.split("/").pop()}.${randomUUID().slice(0, 8)}`, text });
  }
}

/**
 * A "Not merged" / conflict notice describes a branch that is waiting for the owner. Once the child's worktree is gone
 * (abandoned, removed by hand, merged since) it is stale and must not be replayed to the parent (work-wolfpack-UB6wVIT).
 * The "Merged ..." notice is not stale: it is about a worktree that is gone by design. Returns whether anything was dropped.
 */
export function dropStaleMergeNotices(records: readonly ChildRecord[], parentId: string): boolean {
  let changed = false;
  for (const rec of records) {
    if (rec.parentThreadId !== parentId) continue;
    const head = subAgentHead(rec.name, "merge");
    const gone = !rec.workspace || !existsSync(rec.workspace.path);
    const keep = rec.outbox.filter((d) => !(gone && d.text.startsWith(head) && /^(Not merged|Merge conflict)/.test(d.text.slice(head.length))));
    if (keep.length !== rec.outbox.length) {
      rec.outbox = keep;
      changed = true;
    }
  }
  return changed;
}

/** One timer per key, and the growing delay of a delivery that keeps failing. */
export class RetryTimers {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly delays = new Map<string, number>();

  has(key: string): boolean {
    return this.timers.has(key);
  }

  after(key: string, ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(key);
      fn();
    }, ms);
    t.unref();
    this.timers.set(key, t);
  }

  /** The next delay for `key`: doubles from half of `base`, up to 30s. */
  backoff(key: string, base: number): number {
    const delay = Math.min(30_000, (this.delays.get(key) ?? base / 2) * 2);
    this.delays.set(key, delay);
    return delay;
  }

  resetBackoff(key: string): void {
    this.delays.delete(key);
  }

  clear(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}
