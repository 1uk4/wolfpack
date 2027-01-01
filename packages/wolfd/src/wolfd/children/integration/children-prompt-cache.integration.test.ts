import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { section } from "@wolfpack/engine/extension";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../../testing/test-wolf.js";

let tw: TestWolf | undefined;
let root: string | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  if (root) rmSync(root, { recursive: true, force: true });
});

it("a sub-agent's request only grows when the KB outline or memory list changes, also after a resume and a restart; its active task stays live", async () => {
  const text = { wolf_memory: "- topic-one", kb_access: "- outline-one", active_task: "task-one" };
  const requests: string[] = [];
  const step: FauxResponseStep = (ctx) => {
    const all = JSON.stringify(ctx);
    const last = ctx.messages.at(-1)!;
    const said = JSON.stringify(last.content);
    if (all.includes("You are the sub-agent")) {
      requests.push(JSON.stringify(ctx.messages));
      if (requests.length === 1) {
        Object.assign(text, { wolf_memory: "- topic-two", kb_access: "- outline-two" });
        return fauxAssistantMessage(fauxToolCall("read", { path: "missing" }), { stopReason: "toolUse" });
      }
      return fauxAssistantMessage("child done");
    }
    if (last.role === "user" && said.includes("spawn"))
      return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "look" }), { stopReason: "toolUse" });
    if (last.role === "user" && said.includes("again"))
      return fauxAssistantMessage(fauxToolCall("subagent_message", { name: "tester", message: "once more" }), { stopReason: "toolUse" });
    return fauxAssistantMessage("ok");
  };
  root = mkdtempSync(join(tmpdir(), "test-wolf-"));
  mkdirSync(join(root, "agent", "agents"), { recursive: true });
  writeFileSync(
    join(root, "agent", "agents", "tester.md"),
    "---\nname: tester\ndescription: A scripted test agent\nmodel: fast\ntools: read\n---\n\nYou are a test agent.\n",
  );
  const boot = () =>
    startTestWolf({
      script: Array.from({ length: 30 }, () => step),
      root,
      hooks: {
        extensions: (rt) => [
          adaptToDurable(
            { name: "volatile", sections: Object.keys(text).map((k) => section(k, () => text[k as keyof typeof text], { frozen: true })) } as never,
            { wolfDen: rt.den, wolfName: "testwolf" },
          ),
        ],
      },
    });
  const say = async (words: string, runs: number) => {
    await tw!.client.submit(tw!.home, words, { whenBusy: "followUp" });
    await vi.waitFor(() => expect(requests).toHaveLength(runs), { timeout: 8000 });
    await vi.waitFor(async () => expect((await tw!.client.listChildren!(tw!.home))[0]).toMatchObject({ state: "done" }), { timeout: 8000 });
  };
  const appendOnly = () => {
    for (let i = 1; i < requests.length; i++) expect(requests[i]!.startsWith(requests[i - 1]!.slice(0, -1))).toBe(true);
  };

  tw = await boot();
  await say("spawn", 2);
  await say("again", 3);
  await tw.stop();
  tw = await boot();
  await say("again", 4);
  appendOnly();
  expect(requests.at(-1)).not.toContain("outline-two");
  expect(requests.at(-1)).not.toContain("topic-two");
  expect(requests.join()).not.toContain("Context update");

  text.active_task = "task-two";
  await say("again", 5);
  expect(requests.at(-1)).toContain("task-two");
}, 30000);
