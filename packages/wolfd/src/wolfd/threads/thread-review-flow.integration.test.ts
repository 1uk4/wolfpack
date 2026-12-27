/** thread_review through a real wolf: home hands a feature thread off, it replies, home reviews it through the real bridge. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { makeTempRepo, type TempRepo } from "@wolfpack/workspaces";
import { fauxAssistantMessage, fauxToolCall } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";

let tw: TestWolf | undefined;
let repo: TempRepo | undefined;
let api: Server | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  repo?.cleanup();
  repo = undefined;
  await new Promise<void>((r) => (api ? api.close(() => r()) : r()));
  api = undefined;
});

const FEATURE = "work-wolfpack-feat0001";

describe("thread_review over a real wolf", () => {
  it("reports the feature thread's status, branch, opener and last reply to home", async () => {
    api = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith(`/v1/work/${FEATURE}`))
        res.end(JSON.stringify({ item: { id: FEATURE, title: "Demo feature", kind: "feature", stage: "doing", domain: "wolfpack", dependsOn: [] }, body: "" }));
      else res.end(JSON.stringify({ items: [] }));
    });
    await new Promise<void>((r) => api!.listen(0, "127.0.0.1", r));
    const endpoint = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    let seen = "";
    repo = makeTempRepo("demo");
    tw = await startTestWolf({
      script: [
        fauxAssistantMessage("FEATURE_SAYS_DONE"),
        fauxAssistantMessage([fauxToolCall("thread_review", { workId: FEATURE })], { stopReason: "toolUse" }),
        (context) => {
          seen = JSON.stringify((context as { messages: unknown[] }).messages.at(-1));
          return fauxAssistantMessage("reviewed");
        },
      ],
      workspace: repo.dir,
      yaml: `worktree:\n  root: ${repo.root}\n`,
      env: { WORK_ENDPOINT: endpoint, WORK_TOKEN: "t" },
    });
    const t = await tw.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "build it", openerThreadId: tw.home });
    for await (const _ of tw.client.watchTurn(t.id));
    await tw.submit("how is it going?");
    expect(seen).toContain("Thread: idle, branch feat/eat0001-demo-feature, merges into main, autoship tasks, opened by this home.");
    expect(seen).toContain("Last reply:\\nFEATURE_SAYS_DONE");
    expect(seen).not.toContain("Unanswered asks");
  });
});
