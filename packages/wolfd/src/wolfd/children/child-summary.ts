/** A child's summary and closed flag, built from its stored record alone (no thread needed). */
import type { AnyThreadSummary } from "@wolfpack/protocol";
import type { ChildRecord } from "./store/subagent-store.js";
import type { ChildSet } from "./child-state.js";

export interface SummaryEnv {
  wolf: string;
  set: ChildSet;
  /** The parent thread's closed reason, live when it is attached, else the stored one; undefined when open. */
  parentClosed(parentId: string): string | undefined;
}

export function summaryOf(env: SummaryEnv, r: ChildRecord): AnyThreadSummary {
  return {
    id: r.id,
    wolf: env.wolf,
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
    ...(r.state === "queued" ? { queuePosition: env.set.positionOf(r) } : {}),
    ...closedOf(env, r),
  };
}

/** What `threadSummary()` answers for a settled child that has no thread: never busy, no cards, no settings. */
export function dormantSummary(env: SummaryEnv, r: ChildRecord): AnyThreadSummary {
  return { ...summaryOf(env, r), status: "idle" };
}

/**
 * A child is closed (a display/archive flag only: sends are not refused) once its parent thread is closed AND it has settled. Derived, never stored:
 * a running child is left alone and closes when it settles. Nothing is deleted.
 */
export function closedOf(env: SummaryEnv, r: ChildRecord): { closed: true; closedReason: string } | Record<string, never> {
  if (r.state !== "done" && r.state !== "failed" && r.state !== "stopped") return {};
  const reason = env.parentClosed(r.parentThreadId);
  return reason ? { closed: true, closedReason: reason } : {};
}
