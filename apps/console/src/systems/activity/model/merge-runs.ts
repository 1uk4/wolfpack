import type { HistoryRow } from "./history-state";

export type MergedRow = HistoryRow & { count: number };

const same = (a: HistoryRow, b: HistoryRow): boolean =>
  a.verb === b.verb &&
  a.domain === b.domain &&
  a.actor?.kind === b.actor?.kind &&
  (a.actor?.wolf ?? a.actor?.subagent ?? a.actor?.title) === (b.actor?.wolf ?? b.actor?.subagent ?? b.actor?.title);

/** KB pipeline rows are never folded: each promote, consolidate, curate and kb read/write keeps its own topic and outcome. */
const NEVER_MERGED = new Set(["memory-promote", "memory-consolidate", "curate-start", "curate-done", "kb-write", "kb-read"]);

/** Fold consecutive rows of one actor, verb and domain into one row: the first row's identity, the newest time, and a count. */
export function mergeRuns(rows: readonly HistoryRow[]): MergedRow[] {
  const out: MergedRow[] = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && !NEVER_MERGED.has(r.verb) && same(last, r)) {
      last.count += 1;
      last.ts = Math.max(last.ts, r.ts);
    } else out.push({ ...r, count: 1 });
  }
  return out;
}
