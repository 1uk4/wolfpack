/** Feature-thread writes (threads.json) never touch the sub-agent rows in child-threads.json. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { childThreadStore, childThreadsFile } from "./child-threads-store.js";
import {
  claimEndOfFeature,
  releaseEndOfFeature,
  removeThread,
  saveHomeSettings,
  saveThread,
  saveThreadModel,
  setThreadArchived,
  setThreadSettings,
  setThreadWorkspace,
  writeHomeSettingsKeys,
} from "../../threads/threads.js";

let den = "";
afterEach(() => rmSync(den, { recursive: true, force: true }));

it("every feature-thread writer leaves child-threads.json byte-identical", () => {
  den = mkdtempSync(join(tmpdir(), "child-threads-writers-"));
  childThreadStore(den).save([
    {
      id: "w/sub-1",
      conversationId: "41",
      ownerTaskId: "",
      parentThreadId: "w/feature-work-x-1",
      agent: "tester",
      name: "alpha",
      brief: "b",
      tier: "smart",
      cwd: "",
      isolation: "none",
      state: "done",
      startedAt: "2026-12-01T10:00:00.000Z",
      runStartedAt: "2026-12-01T10:00:00.000Z",
      tokens: 5,
      outbox: [],
    },
  ]);
  const before = readFileSync(childThreadsFile(den), "utf8");
  expect(before).toContain("w/sub-1"); // (the file really holds the row)
  const id = "w/feature-work-x-1";
  saveThread(den, { id, conversationId: "9", kind: "feature", workItemId: "work-x-1", title: "f" });
  setThreadSettings(den, id, { tier: "smart", autonomy: "auto-ship", steer: false } as never);
  saveThreadModel(den, id, false, { provider: "p", id: "m" });
  setThreadWorkspace(den, id, undefined, undefined, "main");
  claimEndOfFeature(den, id);
  releaseEndOfFeature(den, id);
  setThreadArchived(den, id, true);
  removeThread(den, id);
  saveHomeSettings(den, { tier: "smart", autonomy: "ask", steer: true } as never);
  writeHomeSettingsKeys(den, { model: null });
  expect(readFileSync(childThreadsFile(den), "utf8")).toBe(before);
});
