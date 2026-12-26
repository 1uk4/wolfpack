// How a thread's git row and cost read in the status line. Pure: the views and the frame data seam call these.
import { costText } from "@/src/shared/cost";
import type { ThreadCost, ThreadGit } from "@wolfpack/protocol";

type GitRow = Exclude<ThreadGit, { worktree: null }>;

/** `branch ↑2 ↓1 • 3 changed`: ahead and behind show only when not zero, and so does the changed count. */
export function gitLabel(g: GitRow): string {
  return `${g.branch}${g.ahead > 0 ? ` ↑${g.ahead}` : ""}${g.behind > 0 ? ` ↓${g.behind}` : ""}${g.changed > 0 ? ` • ${g.changed} changed` : ""}`;
}

const compact = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** `$0.43 • 1.2k in / 340 out • 7 calls`, or `no cost data` for a null usd; a partial total adds `since 2026-11-20`. */
export function costLabel(c: ThreadCost): string {
  // The billing split is optional (older wolves); without it the figure is shown untagged rather than guessed.
  const split = c.apiUsd !== undefined || c.notionalUsd !== undefined || c.otherUsd !== undefined;
  const usd = split
    ? costText({ apiUsd: c.apiUsd ?? 0, notionalUsd: c.notionalUsd ?? 0, otherUsd: c.otherUsd ?? 0, calls: c.calls })
    : c.usd === null
      ? "no cost data"
      : `Cost $${c.usd.toFixed(2)}`;
  const since = c.partial && c.since ? ` (since ${c.since.slice(0, 10)})` : "";
  return `${usd} • ${compact(c.input)} in / ${compact(c.output)} out • ${c.calls} ${c.calls === 1 ? "call" : "calls"}${since}`;
}
