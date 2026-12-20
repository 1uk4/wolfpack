/** Views: summaries, closed flags and lookups, built from the records and the port. */
import type { LedgerEntry, AnyThreadSummary } from "@wolfpack/protocol";
import { positionOf } from "../subagent-records.js";
import type { ChildRecord } from "../subagent-store.js";
import { type ChildCtx } from "./child-ctx.js";

export function children(ctx: ChildCtx, parentThreadId: string): AnyThreadSummary[] {
  return ctx.records.filter((r) => r.parentThreadId === parentThreadId).map((r) => ctx.port.thread(r.id)?.threadSummary() ?? summaryOf(ctx, r));
}

// ---- header git tree ----
/** The child's record (its worktree, cwd and parent), or undefined for a thread that is not a subagent. */
export function recordOf(ctx: ChildCtx, threadId: string): ChildRecord | undefined {
  return ctx.records.find((r) => r.id === threadId);
}

/** The children of a thread that are still live (queued, running or waiting), with the worktree each works in. */
export function liveWorktrees(ctx: ChildCtx, parentThreadId: string): { threadId: string; name: string; branch: string; path: string }[] {
  return ctx.records
    .filter((r) => r.parentThreadId === parentThreadId && r.workspace && (r.state === "queued" || r.state === "running" || r.state === "waiting"))
    .map((r) => ({ threadId: r.id, name: r.name, branch: r.workspace!.branch, path: r.workspace!.path }));
}

export function ledgerOf(ctx: ChildCtx, childThreadId: string): LedgerEntry[] | undefined {
  return ctx.records.some((r) => r.id === childThreadId) ? ctx.log.read(childThreadId) : undefined;
}

export function isChild(ctx: ChildCtx, threadId: string): boolean {
  return ctx.records.some((r) => r.id === threadId);
}

/** The child's summary built from its record, or undefined for a thread that is not a subagent. */
export function summaryById(ctx: ChildCtx, threadId: string): AnyThreadSummary | undefined {
  const r = recordOf(ctx, threadId);
  return r ? summaryOf(ctx, r) : undefined;
}

export function summaryOf(ctx: ChildCtx, r: ChildRecord): AnyThreadSummary {
  return {
    id: r.id,
    wolf: ctx.port.name,
    kind: "subagent",
    title: r.name,
    parentThreadId: r.parentThreadId,
    agent: r.agent,
    state: r.state,
    startedAt: r.startedAt,
    ...(r.runStartedAt ? { runStartedAt: r.runStartedAt } : {}),
    ...(r.finishedAt ? { finishedAt: r.finishedAt } : {}),
    ...(r.step ? { step: r.step } : {}),
    tokens: r.tokens,
    ...(r.taskId ? { taskId: r.taskId } : {}),
    ...(r.state === "queued" ? { queuePosition: positionOf(ctx.records, r) } : {}),
    ...closedOf(ctx, r), // Also stored on the thread's summary: closedOf reads the parent's stored flag.
  };
}

/**
 * A child is closed (a display/archive flag only: sends are not refused) once its parent thread is closed AND it has settled. Derived, never stored:
 * a running child is left alone and closes when it settles; a restart or a graduation from before this rule closes
 * the children of an already closed parent with no migration. Nothing is deleted.
 */
export function closedById(ctx: ChildCtx, id: string): { closed: true; closedReason: string } | undefined {
  const r = ctx.records.find((o) => o.id === id);
  const c = r ? closedOf(ctx, r) : undefined;
  return c && "closed" in c ? (c as { closed: true; closedReason: string }) : undefined;
}

export function closedOf(ctx: ChildCtx, r: ChildRecord): { closed: true; closedReason: string } | Record<string, never> {
  if (r.state !== "done" && r.state !== "failed" && r.state !== "stopped") return {};
  const parent = ctx.port.thread(r.parentThreadId)?.summary;
  return parent?.closed ? { closed: true, closedReason: parent.closedReason ?? "Its feature has graduated." } : {};
}

/**
 * The parent thread was closed: announce its children (nested ones after their parents) whose summary now shows
 * closed; running ones are skipped and close when they settle. Returns the ids of the children now closed.
 * Idempotent: an already closed child is not re-announced. `seen` guards against a parent cycle.
 */
export function closeChildrenOf(ctx: ChildCtx, parentThreadId: string, seen: Set<string> = new Set()): string[] {
  if (seen.has(parentThreadId)) return [];
  seen.add(parentThreadId);
  const out: string[] = [];
  for (const r of ctx.records.filter((o) => o.parentThreadId === parentThreadId)) {
    if (seen.has(r.id)) continue;
    const thread = ctx.port.thread(r.id);
    if (thread && !thread.summary.closed && closedOf(ctx, r).closed) {
      ctx.announce(r);
      thread.closeAsChild(); // Only close/discard supersedes a child's cards. A child that stops, fails or finishes keeps them: answering one starts a turn on it and resumes it.
    }
    if (ctx.port.thread(r.id)?.summary.closed) out.push(r.id, ...closeChildrenOf(ctx, r.id, seen));
  }
  return out;
}
