/** Boot recovery writes to the row as it is after the report, not as it was read at boot. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadThreads, removeThread, saveThread, type SavedThread } from "../threads/threads.js";
import { LoopThreads } from "./loop-thread.js";

const row = (id: string): SavedThread => ({ id, conversationId: "1", kind: "loop", workItemId: "work-wolfpack-loop0001", runId: id, title: id });

describe("recoverSaved", () => {
  it("keeps what was written to a row while its report was on the way, and does not bring back a removed one", async () => {
    const den = mkdtempSync(join(tmpdir(), "loop-recover-"));
    try {
      saveThread(den, row("replied"));
      saveThread(den, row("gone"));
      const rows = loadThreads(den);
      let reported = 0;
      const report = async (_w: string, runId: string) => {
        if (runId === "replied") saveThread(den, { ...row("replied"), ownerRepliedAt: "2027-01-01T00:00:00.000Z", autonomy: "ask" });
        else removeThread(den, "gone");
        reported++;
      };
      new LoopThreads({ name: "w", opts: { den }, report } as never).recoverSaved(rows);
      await vi.waitFor(() => expect(reported).toBe(2));
      await vi.waitFor(() => expect(loadThreads(den)[0]).toHaveProperty("closedReason", "wolfd restarted"));
      expect(loadThreads(den)).toMatchObject([{ id: "replied", ownerRepliedAt: "2027-01-01T00:00:00.000Z", autonomy: "ask" }]);
    } finally {
      rmSync(den, { recursive: true, force: true });
    }
  });
});
