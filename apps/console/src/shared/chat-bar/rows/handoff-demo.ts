/**
 * Dev-only screenshot aid: localStorage "wolfpack.dev.handoffDemo" = 1..4 adds that many sample hand-off rows: a fresh one, one opening, a
 * held answer and a failed one. They never reach the wolf. Inert in production builds.
 */
import type { PendingCard } from "@wolfpack/protocol";

const sample = (id: string, title: string, meta: Record<string, unknown>, extra: Record<string, unknown> = {}): PendingCard =>
  ({
    callId: `handoff-demo-${id}`,
    raisedAt: "",
    ...extra,
    card: {
      tool: "thread_open",
      fields: [{ id: "confirm", kind: "confirm", label: title }],
      meta: { workId: `work-wolfpack-demo${id}`, title, text: "Opens its own thread and worktree and sends it a short pointer to the plan.", ...meta },
    },
  }) as unknown as PendingCard;

const SAMPLES = [
  sample("1", "Sample feature", { row: "handoff" }),
  sample("2", "A sample that is opening", { row: "handoff", state: "opening" }),
  sample("3", "A sample with a held answer", {}, { heldAnswer: { confirm: { value: true } } }),
  sample("4", "A sample that failed to open", { row: "handoff", error: "Could not make the worktree." }),
];

export function handoffDemoCards(): PendingCard[] {
  if (process.env.NODE_ENV === "production") return [];
  try {
    const n = Number(globalThis.localStorage?.getItem("wolfpack.dev.handoffDemo"));
    return Number.isInteger(n) && n >= 1 ? SAMPLES.slice(0, n) : [];
  } catch {
    return [];
  }
}

export const isDemoHandoff = (callId: string): boolean => callId.startsWith("handoff-demo-");

/** A press succeeds after a second, except on the failed sample. */
export const demoHandoffAnswer = (callId: string): Promise<void> =>
  new Promise((resolve, reject) => setTimeout(() => (callId === "handoff-demo-4" ? reject(new Error("demo")) : resolve()), 1000));
