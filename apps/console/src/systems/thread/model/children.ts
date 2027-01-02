import type { SubagentSummary } from "@wolfpack/protocol";

/** done, failed and stopped are settled; a child with no state yet counts as running. */
export const isSettled = (c: Pick<SubagentSummary, "state">): boolean => c.state === "done" || c.state === "failed" || c.state === "stopped";
/** The call id of the latest returned spawn or resume: the list has changed then, whether or not `thread.child-updated` arrives. */
export const lastHelperCall = (messages: readonly { parts: readonly { type: string; state?: string; toolCallId?: string }[] }[]): string =>
  messages.flatMap((m) => m.parts).findLast((p) => (p.type === "tool-subagent" || p.type === "tool-subagent_message") && p.state?.startsWith("output-"))
    ?.toolCallId ?? "";
export const mayHaveLiveChild = (list: unknown): boolean => !Array.isArray(list) || (list as Pick<SubagentSummary, "state">[]).some((c) => !isSettled(c));

export function stateLabel(c: Pick<SubagentSummary, "state" | "queuePosition">): string {
  switch (c.state) {
    case "queued":
      return c.queuePosition ? `queued #${c.queuePosition}` : "queued";
    case "waiting":
      return "waiting on parent";
    case undefined:
      return "running";
    default:
      return c.state;
  }
}

/** "42s", "3m 05s", "1h 02m". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/**
 * Elapsed times of a child at `now`: total since startedAt, and a separate turn time only when the child was resumed
 * (runStartedAt later than startedAt, both valid). A settled child stops at finishedAt. No valid startedAt: no times.
 */
export function childTimes(
  c: Pick<SubagentSummary, "state" | "startedAt" | "runStartedAt" | "finishedAt">,
  now: number,
): { total: string; turn?: string } | null {
  const start = c.startedAt ? Date.parse(c.startedAt) : NaN;
  if (Number.isNaN(start)) return null;
  const fin = c.finishedAt ? Date.parse(c.finishedAt) : NaN;
  const end = isSettled(c) && !Number.isNaN(fin) ? fin : now;
  const run = c.runStartedAt ? Date.parse(c.runStartedAt) : NaN;
  const resumed = !Number.isNaN(run) && run > start;
  return { total: formatElapsed(end - start), ...(resumed ? { turn: formatElapsed(end - run) } : {}) };
}

/** What the strip shows: unsettled children, in the order the server gave them. */
export const activeChildren = (children: readonly SubagentSummary[]): SubagentSummary[] => children.filter((c) => !isSettled(c));

/** Lay `incoming` over `base` by id: a known child is replaced in place, a new one is appended. Pages and events both go through this. */
export function mergeChildren(base: readonly SubagentSummary[], incoming: readonly SubagentSummary[]): SubagentSummary[] {
  const out = [...base];
  for (const c of incoming) {
    const i = out.findIndex((x) => x.id === c.id);
    if (i < 0) out.push(c);
    else out[i] = c;
  }
  return out;
}
