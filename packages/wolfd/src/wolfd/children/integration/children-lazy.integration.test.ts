/**
 * A restart leaves settled children without a thread until something uses one: clients see the same threads, and opening,
 * messaging, stopping and closing them behave as before.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineConversation } from "@wolfpack/engine/turn";
import { isSubagentConversation, unmarkSubagentConversation } from "@wolfpack/engine/tools/fence.js";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../testing/scripted-model.js";
import type { Children } from "../children.js";
import { startTestWolf, type TestWolf } from "../../testing/test-wolf.js";
import { readChildren, writeChildren } from "../../testing/child-registry.js";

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
  const text = typeof last.content === "string" ? last.content : (last.content as Array<{ text?: string }>).map((b) => b.text ?? "").join("");
  if (child) return fauxAssistantMessage(`DONE(${text})`);
  if (last.role === "toolResult") return fauxAssistantMessage("ok");
  if (text === "spawn") return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "first" }), { stopReason: "toolUse" });
  if (text === "stop") return fauxAssistantMessage(fauxToolCall("subagent_stop", { name: "tester" }), { stopReason: "toolUse" });
  if (text === "message") return fauxAssistantMessage(fauxToolCall("subagent_message", { name: "tester", message: "more" }), { stopReason: "toolUse" });
  return fauxAssistantMessage("ack");
};
const boot = async (root: string, log?: (line: string) => void) =>
  (live = await startTestWolf({ script: Array.from({ length: 30 }, () => step), root, ...(log ? { log } : {}) }));

const child = async (w: TestWolf): Promise<AnyThreadSummary> => (await w.client.listChildren!(w.home))[0]!;
const threads = async (w: TestWolf) => (await w.client.listThreads("testwolf", { all: true })).filter((t) => t.kind === "subagent");
const texts = async (w: TestWolf, id: string) => (await w.client.getThread(id)).messages.map((m) => m.text);
const attached = (w: TestWolf, id: string) => w.wolf.server.threads.has(id);
const doneWith = (w: TestWolf, id: string, reply: string) =>
  vi.waitFor(
    async () => {
      expect((await texts(w, id)).at(-1)).toBe(reply);
      expect((await child(w)).state).toBe("done");
      expect((await w.client.getThread(w.home)).busy).toBe(false);
    },
    { timeout: 8000 },
  );

/** One finished child, then the wolf stopped; `edit` changes the stored records before the next boot. */
async function settled(): Promise<{ root: string; id: string; summary: AnyThreadSummary; conversationId: string; den: string }> {
  const root = mkdtempSync(join(tmpdir(), "lazy-"));
  roots.push(root);
  mkdirSync(join(root, "agent", "agents"), { recursive: true });
  writeFileSync(join(root, "agent", "agents", "tester.md"), PROFILE);
  const w = await boot(root);
  await w.client.submit(w.home, "spawn", { whenBusy: "reject" });
  await vi.waitFor(async () => expect((await child(w))?.state).toBe("done"), { timeout: 8000 });
  const { id } = await child(w);
  await doneWith(w, id, "DONE(first)");
  const den = w.wolf.config.den;
  // The owner task is released a moment after the turn ends; a child that still has one is attached at startup.
  await vi.waitFor(() => expect(readChildren(den)[0]!.ownerTaskId).toBe(""), { timeout: 8000 });
  const summary = (await threads(w))[0]!;
  const conversationId = readChildren(den)[0]!.conversationId;
  await w.stop();
  live = undefined;
  return { root, id, summary, conversationId, den };
}

describe("a settled child after a restart", () => {
  it("is listed as before without a thread, and two simultaneous opens attach it once", async () => {
    const { root, id, summary } = await settled();
    const w = await boot(root);

    expect(attached(w, id)).toBe(false);
    expect(await threads(w)).toEqual([summary]);
    expect(await child(w)).toEqual(summary);
    expect(attached(w, id)).toBe(false);

    const made: string[] = [];
    const set = w.wolf.server.threads.set.bind(w.wolf.server.threads);
    vi.spyOn(w.wolf.server.threads as Map<string, unknown>, "set").mockImplementation((k, v) => (made.push(k), set(k, v as never)));
    const [a, b] = await Promise.all([texts(w, id), texts(w, id)]);
    expect(a).toEqual(["first", "DONE(first)"]);
    expect(b).toEqual(a);
    expect(made).toEqual([id]);
    expect(await threads(w)).toEqual([summary]);
  });

  it("is held to the sub-agent lockdown before it has a thread, and a message resumes it", async () => {
    const { root, id, conversationId } = await settled();
    unmarkSubagentConversation(conversationId); // (the first boot ran in this process: only the restart may mark it now)
    const w = await boot(root);

    expect(attached(w, id)).toBe(false);
    expect(isSubagentConversation(conversationId)).toBe(true);

    await w.client.submit(id, "again", { whenBusy: "reject" });
    await doneWith(w, id, "DONE(again)");
  });

  it.each(["stop", "message"])("takes its parent's %s while it still has no thread", async (op) => {
    const { root, id } = await settled();
    const w = await boot(root);
    expect(attached(w, id)).toBe(false);
    const told = async () => (await w.client.getThread(w.home)).messages.flatMap((m) => m.tools ?? []).map((t) => JSON.stringify(t));
    const say = async (text: string) => {
      await w.client.submit(w.home, text, { whenBusy: "reject" });
      for await (const _ of w.client.watchTurn(w.home));
    };

    await say(op);
    if (op === "stop") {
      expect(attached(w, id)).toBe(true);
      expect((await told()).at(-1)).toContain("is not running (done)");
    } else await doneWith(w, id, "DONE(more)");
  });

  it("stays without a thread after a failed load, says to try again, and loads on the next use", async () => {
    const { root, id } = await settled();
    const lines: string[] = [];
    const w = await boot(root, (l) => lines.push(l));
    vi.spyOn(w.wolf.server.threads as Map<string, unknown>, "set").mockImplementationOnce(() => {
      throw new Error("disk on fire");
    });

    await expect(w.client.getThread(id)).rejects.toMatchObject({ code: "engine_error", message: expect.stringContaining("try again") });
    expect(attached(w, id)).toBe(false);
    expect(lines.join("\n")).toContain("disk on fire");
    expect(await texts(w, id)).toEqual(["first", "DONE(first)"]);
  });

  it("leaves nothing watching when the wolf closes while it loads, and loads nothing afterwards", async () => {
    const { root, id } = await settled();
    const w = await boot(root);
    const { subagents } = w.wolf.server as unknown as { subagents: Children };
    const { port } = subagents.ctx;
    const real = port.attachChild;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const attach = vi.spyOn(port, "attachChild").mockImplementationOnce(async (...a) => (await gate, real(...a)));

    const opening = subagents.open(id);
    subagents.close();
    const settledNow = subagents.settled().then(() => attached(w, id));
    release();
    // The wolf closes the threads it has once this settles, so the one in flight must be among them.
    expect(await settledNow).toBe(true);
    await opening;
    expect([subagents.ctx.unobserve.size, subagents.ctx.parentWatch.size]).toEqual([0, 0]);

    subagents.ctx.set.dormant.set(id, { conv: {} as EngineConversation, closed: false });
    await expect(subagents.open(id)).rejects.toThrow(/try again/);
    expect(attach).toHaveBeenCalledTimes(1);
  });

  it("stays unlisted and unopenable when its conversation is gone", async () => {
    const { root, id, den } = await settled();
    writeChildren(den, [{ ...readChildren(den)[0]!, conversationId: "999999" }]);
    const w = await boot(root);

    expect(await threads(w)).toEqual([]);
    await expect(w.client.getThread(id)).rejects.toThrow(/thread/);
    expect((await child(w)).state).toBe("done");
  });

  it("is attached at startup while a message for it still waits on disk", async () => {
    const { root, id, den } = await settled();
    mkdirSync(join(den, "held"), { recursive: true });
    writeFileSync(join(den, "held", `${encodeURIComponent(id)}.json`), "[]");
    const w = await boot(root);

    expect(attached(w, id)).toBe(true);
  });
});
