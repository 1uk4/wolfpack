/** After a restart a settled child of a parent that is closed in threads.json but not attached is listed closed, from the stored rows alone. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../../testing/test-wolf.js";

const PROFILE = "---\nname: tester\ndescription: A scripted test agent\nmodel: fast\ntools: read, grep\n---\n\nYou are a test agent.\n";
const roots: string[] = [];
let live: TestWolf | undefined;
afterEach(async () => {
  await live?.stop();
  live = undefined;
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const step: FauxResponseStep = async (ctx) => {
  const child = JSON.stringify(ctx.messages.filter((m) => m.role === "system")).includes("You are the sub-agent");
  const last = ctx.messages[ctx.messages.length - 1]!;
  const text = typeof last.content === "string" ? last.content : (last.content as Array<{ type: string; text?: string }>).map((b) => b.text ?? "").join("");
  if (child) return fauxAssistantMessage("CHILD_DONE");
  if (last.role === "toolResult") return fauxAssistantMessage("spawned");
  if (text.startsWith("spawn"))
    return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "quick work", name: "quick" }), { stopReason: "toolUse" });
  return fauxAssistantMessage("ack");
};
const boot = (root: string) => startTestWolf({ script: Array.from({ length: 30 }, () => step), root });

describe("children of a closed parent that is not attached at recover", () => {
  it("lists the settled child with the stored state and the parent's stored closed reason", async () => {
    const root = mkdtempSync(join(tmpdir(), "childset-"));
    roots.push(root);
    let w = await boot(root);
    mkdirSync(join(root, "agent", "agents"), { recursive: true });
    writeFileSync(join(root, "agent", "agents", "tester.md"), PROFILE);
    await w.client.submit(w.home, "spawn", { whenBusy: "reject" });
    await new Promise<void>((resolve, reject) => {
      const t0 = Date.now();
      const poll = async () => {
        const kids = (await w.client.listThreads("testwolf", { all: true })).filter((t) => t.kind === "subagent");
        if (kids[0]?.state === "done") return resolve();
        if (Date.now() - t0 > 20000) return reject(new Error("child never finished"));
        setTimeout(poll, 50);
      };
      void poll();
    });
    const den = w.wolf.config.den;
    await w.stop();
    const parent = "testwolf/feature-work-x-1";
    const childFile = join(den, "wolfd", "child-threads.json");
    const rows = JSON.parse(readFileSync(childFile, "utf8")) as { threads: Array<{ summary: { parentThreadId: string } }> };
    rows.threads[0]!.summary.parentThreadId = parent;
    writeFileSync(childFile, JSON.stringify(rows));
    writeFileSync(
      join(den, "wolfd", "threads.json"),
      JSON.stringify({
        threads: [{ id: parent, conversationId: "999", kind: "feature", workItemId: "work-x-1", title: "f", closedReason: "Its feature has graduated." }],
      }),
    );

    w = await boot(root);
    live = w;
    const kid = (await w.client.listThreads("testwolf", { all: true })).find((t) => t.kind === "subagent")!;
    expect(kid).toMatchObject({
      kind: "subagent",
      state: "done",
      title: "quick",
      parentThreadId: parent,
      closed: true,
      closedReason: "Its feature has graduated.",
    });
  });
});
