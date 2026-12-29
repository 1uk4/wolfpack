/** Retention of loop run threads (work-wolfpack-kb6NIjj). */
import { describe, expect, it } from "vitest";
import type { SavedThread } from "../threads/threads.js";
import { pruneLoopThreads } from "./loop-prune.js";

const row = (id: string, work: string, n: number, closed = "loop run finished"): SavedThread =>
  ({
    id,
    conversationId: `c-${id}`,
    kind: "loop",
    workItemId: work,
    title: id,
    createdAt: new Date(Date.UTC(2027, 0, 1, 0, n)).toISOString(),
    ...(closed ? { closedReason: closed } : {}),
  }) as SavedThread;

describe("pruneLoopThreads", () => {
  it("removes the oldest closed threads of one loop beyond keep, never another loop's or a live one", () => {
    const rows = [...Array.from({ length: 53 }, (_, i) => row(`a${i}`, "work-x-a", i)), row("b0", "work-x-b", 0), row("a-live", "work-x-a", -5, "")];
    const out = pruneLoopThreads(rows, "work-x-a", 50, () => false);
    expect(out.sort()).toEqual(["a0", "a1", "a2"]);
    expect(pruneLoopThreads([row("a9", "work-x-a", 0), row("a8", "work-x-a", 1)], "work-x-a", 1, (id) => id === "a9")).toEqual([]);
  });

  it("keeps a run the owner replied to, and does not count it", () => {
    const rows = [{ ...row("old", "work-x-a", 0), ownerRepliedAt: "2027-01-02T00:00:00.000Z" }, row("a1", "work-x-a", 1), row("a2", "work-x-a", 2)];
    expect(pruneLoopThreads(rows, "work-x-a", 1, () => false)).toEqual(["a1"]);
  });
});
