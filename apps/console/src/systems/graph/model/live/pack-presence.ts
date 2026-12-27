/**
 * Presence thread fields (waiting, step, task: the F11 report frame) to what the live overlay draws (pure).
 * Status uses the pack graph's closed set (`PackGraphNodeStatus`); the bound task is a `work:` node id, only when that node is on the map.
 */
import type { PackGraphNodeStatus, PresenceThread } from "@wolfpack/protocol";

export interface ThreadOverlay {
  status: PackGraphNodeStatus;
  waiting?: number;
  step?: string;
  workNode?: string;
}

export function presenceThreadOverlay(
  t: Pick<PresenceThread, "waiting" | "step" | "task">,
  live: { active: boolean; needsYou: boolean },
  has: (nodeId: string) => boolean,
): ThreadOverlay {
  const waiting = t.waiting && t.waiting > 0 ? t.waiting : undefined;
  const status: PackGraphNodeStatus = live.needsYou ? "needs-you" : waiting ? "queued" : live.active ? "active" : "idle";
  const short = t.task ? (/^work-[a-z0-9]+-(.+)$/i.exec(t.task)?.[1] ?? t.task) : undefined;
  const node = short ? `work:${short}` : undefined;
  return {
    status,
    ...(waiting ? { waiting } : {}),
    ...(t.step ? { step: t.step } : {}),
    ...(node && has(node) ? { workNode: node } : {}),
  };
}
