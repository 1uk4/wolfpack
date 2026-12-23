/** Dev-only screenshot aid: localStorage "wolfpack.dev.queuedDemo" = 1..6 adds that many sample rows to the queued stack. Inert in production builds. */
import type { QueuedRow } from "../../systems/thread/model/session";

const SAMPLES: QueuedRow[] = [
  { id: "demo-1", kind: "message", text: "Also check whether orion finished the nightly sweep" },
  { id: "demo-2", kind: "answers", text: "Questionnaire answers", pages: 3 },
  { id: "demo-3", kind: "message", text: "Then summarise the open items as a list" },
  { id: "demo-4", kind: "message", text: "Rebase the feature branch once CI is green" },
  { id: "demo-5", kind: "message", text: "Ping me when the deploy to staging is done" },
  { id: "demo-6", kind: "message", text: "Archive the finished work items from last week" },
];

/** Demo rows the × removed this page load (memory only). */
const dismissed = new Set<string>();

/** Remove one demo row locally (dev-only; the × on a demo message row). */
export function dismissQueuedDemo(id: string): void {
  dismissed.add(id);
}

/** The sample rows for the stored count; [] when unset, out of range, or in production. */
export function queuedDemoRows(): QueuedRow[] {
  if (process.env.NODE_ENV === "production") return [];
  try {
    const n = Number(globalThis.localStorage?.getItem("wolfpack.dev.queuedDemo"));
    return Number.isInteger(n) && n >= 1 && n <= 6
      ? SAMPLES.slice(0, n)
          .filter((r) => !dismissed.has(r.id))
          .map((r) => (r.kind === "message" ? { ...r, removable: true } : r))
      : [];
  } catch {
    return [];
  }
}
