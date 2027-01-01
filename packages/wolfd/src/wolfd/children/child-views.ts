/** Views: the children of a parent, the live worktrees, a child's ledger, and the close announcement. */
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { type ChildCtx } from "./child-ctx.js";
import { closedOf, dormantSummary, summaryOf, type SummaryEnv } from "./child-summary.js";
import type { ChildSet } from "./child-state.js";
import type { ChildRecord } from "./store/subagent-store.js";
import type { ThreadRuntime } from "../threads/thread.js";

/** The parent's children, a child whose thread never attached included (its summary comes from the stored record). */
export function children(ctx: ChildCtx, parentThreadId: string): AnyThreadSummary[] {
  return ctx.set
    .byParent(parentThreadId)
    .map((r) => (ctx.set.dormant.has(r.id) ? dormantSummary(ctx.env, r) : (ctx.port.thread(r.id)?.threadSummary() ?? summaryOf(ctx.env, r))));
}

/** The children of a thread that are still live (queued, running or waiting), with the worktree each works in. */
export function liveWorktrees(ctx: ChildCtx, parentThreadId: string): { threadId: string; name: string; branch: string; path: string }[] {
  return ctx.set
    .byParent(parentThreadId)
    .filter((r) => r.workspace && (r.state === "queued" || r.state === "running" || r.state === "waiting"))
    .map((r) => ({ threadId: r.id, name: r.name, branch: r.workspace!.branch, path: r.workspace!.path }));
}

/** What closing a parent's children needs: the child set and summaries, the live threads, and the announcement. */
export interface CloseEnv {
  set: ChildSet;
  env: SummaryEnv;
  thread(id: string): ThreadRuntime | undefined;
  announce(rec: ChildRecord): void;
}

/**
 * The parent thread was closed: announce its children (nested ones after their parents) whose summary now shows
 * closed; running ones are skipped and close when they settle. Returns the ids of the children now closed.
 * Idempotent: an already closed child is not re-announced. `seen` guards against a parent cycle.
 */
export function closeChildrenOf(c: CloseEnv, parentThreadId: string, seen: Set<string> = new Set()): string[] {
  if (seen.has(parentThreadId)) return [];
  seen.add(parentThreadId);
  const out: string[] = [];
  for (const r of c.set.byParent(parentThreadId)) {
    if (seen.has(r.id)) continue;
    const dormant = c.set.dormant.get(r.id);
    const thread = dormant ? undefined : c.thread(r.id);
    if (dormant && !dormant.closed && closedOf(c.env, r).closed) {
      dormant.closed = true;
      c.announce(r);
    } else if (thread && !thread.summary.closed && closedOf(c.env, r).closed) {
      c.announce(r);
      thread.closeAsChild(); // Only close/discard supersedes a child's cards. A child that stops, fails or finishes keeps them: answering one starts a turn on it and resumes it.
    }
    if (dormant ? dormant.closed : c.thread(r.id)?.summary.closed) out.push(r.id, ...closeChildrenOf(c, r.id, seen));
  }
  return out;
}
