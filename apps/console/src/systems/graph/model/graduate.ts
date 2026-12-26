/**
 * When a node in the graph pane may graduate and why not (pure). A copy of the Work system's rule, which the graph cannot import
 * (drift risk accepted; the wolf re-checks readiness anyway). Kinds are read by role from the default workspace shape.
 *  feature     has tasks and all are complete. With the tasks unknown a shipped feature counts as ready.
 *  initiative  not standing. With features: ready when every feature is graduated or archived. With no features but tasks: ready when every non-archived
 *              task is complete. No children: shown, not ready ("no features yet"). Unknown children (null): no button.
 *  task/issue/spike  complete and loose (no parent, or under a container such as the Inbox); anything else shows no button.
 * tests/systems/graph/graph-graduate.test.tsx runs the same cases through both copies and expects equal answers.
 */
import { DEFAULT_STAGE_PHASES, DEFAULT_WORKSPACE_SHAPE, isComplete, isDone, roleOfKind } from "@wolfpack/work";

export interface GraduateState {
  show: boolean;
  ready: boolean;
  /** Why it is disabled ("2 tasks open"); "" when ready. */
  reason: string;
}

export const NO_GRADUATE: GraduateState = { show: false, ready: false, reason: "" };

const role = (kind: string) => roleOfKind(DEFAULT_WORKSPACE_SHAPE, kind);
const complete = (stage: string): boolean => isComplete(stage, DEFAULT_STAGE_PHASES);

export function graduateState(
  item: { kind: string; stage: string; graduated?: boolean; archived?: boolean; container?: boolean; standing?: boolean },
  kids: readonly { stage: string; kind?: string; graduated?: boolean; archived?: boolean }[] | null,
  parent: { container?: boolean } | null = null,
): GraduateState {
  if (item.container || item.graduated || item.archived) return NO_GRADUATE;
  const r = role(item.kind);
  if (r === "unit") return complete(item.stage) && (!parent || parent.container) ? { show: true, ready: true, reason: "" } : NO_GRADUATE;
  if (r === "container") {
    if (item.standing || kids === null) return NO_GRADUATE;
    const features = kids.filter((k) => role(k.kind ?? "") === "deliverable");
    if (features.length === 0) {
      const units = kids.filter((k) => role(k.kind ?? "") === "unit");
      const open = units.filter((u) => !u.archived && !complete(u.stage)).length;
      if (units.length === 0) return { show: true, ready: false, reason: "no features yet" };
      return open > 0 ? { show: true, ready: false, reason: `${open} task${open === 1 ? "" : "s"} open` } : { show: true, ready: true, reason: "" };
    }
    const open = features.filter((f) => !f.graduated && !f.archived).length;
    return open > 0 ? { show: true, ready: false, reason: `${open} feature${open === 1 ? "" : "s"} not graduated` } : { show: true, ready: true, reason: "" };
  }
  if (r !== "deliverable") return NO_GRADUATE;
  if (kids === null) {
    const ready = isDone(item.stage, DEFAULT_STAGE_PHASES);
    return { show: true, ready, reason: ready ? "" : "not shipped yet" };
  }
  if (kids.length === 0) return { show: true, ready: false, reason: "no tasks yet" };
  const open = kids.filter((t) => !t.archived && !complete(t.stage)).length;
  if (open > 0) return { show: true, ready: false, reason: `${open} task${open === 1 ? "" : "s"} open` };
  return { show: true, ready: true, reason: "" };
}

/** The fields of a thread row the guard reads (the wire summary has more). */
export interface ThreadFact {
  id: string;
  kind?: string;
  status?: string;
  closed?: boolean;
  boundItem?: string;
  boundWorkItem?: string;
  parentThreadId?: string;
  state?: string;
}

/** WK-16.6: a feature whose thread is still running is not graduated under it. A copy of the Work rule (the graph cannot import it): an open feature thread bound to the item is busy, or has a child thread queued, running or waiting. */
export function featureThreadRunning(threads: readonly ThreadFact[], itemId: string): boolean {
  const mine = threads.filter((t) => t.kind === "feature" && !t.closed && (t.boundItem ?? t.boundWorkItem) === itemId);
  return mine.some((t) => t.status === "busy" || threads.some((c) => c.parentThreadId === t.id && ["queued", "running", "waiting"].includes(c.state ?? "")));
}
