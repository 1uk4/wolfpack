import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Card } from "@wolfpack/protocol";
import { Type } from "@wolfpack/engine/extension";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import type { ExtensionRuntime } from "../../run.js";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../testing/scripted-model.js";
import { answerPaged, askCall } from "../../testing/test-ask-call.js";
import { startTestWolf, type TestWolf } from "../../testing/test-wolf.js";

let tw: TestWolf | undefined;
let root: string | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

const PROFILE = "---\nname: tester\ndescription: A scripted test agent\nmodel: fast\ntools: read\n---\n\nYou are a test agent.\n";

const cardTools = (rt: ExtensionRuntime) =>
  adaptToDurable(
    {
      name: "test-cards",
      tools: [
        {
          name: "old_handoff",
          description: "raise a hand-off card",
          raisesCard: true,
          parameters: Type.Object({}),
          async execute() {
            const card: Card = { tool: "thread_open", fields: [{ id: "confirm", kind: "confirm", label: "Hand off?" }] };
            return { content: [{ type: "text" as const, text: "asked" }], card };
          },
        },
      ],
    },
    { wolfDen: rt.den, wolfName: "testwolf", onCardTool: rt.onCardTool },
  );

async function boot(names: string[]) {
  const gates = new Map(
    names.map((n) => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => (resolve = r));
      return [n, { promise, resolve }];
    }),
  );
  const step: FauxResponseStep = async (ctx, options) => {
    const child = JSON.stringify(ctx.messages.filter((m) => m.role === "system")).includes("You are the sub-agent");
    const last = ctx.messages.at(-1)!;
    const text = typeof last.content === "string" ? last.content : (last.content as Array<{ text?: string }>).map((b) => b.text ?? "").join("");
    const call = (tool: string, args: Record<string, string>) => fauxAssistantMessage(fauxToolCall(tool, args), { stopReason: "toolUse" });
    if (child) {
      const name = names.find((n) => JSON.stringify(ctx.messages).includes(`WORK-${n}`))!;
      await Promise.race([gates.get(name)!.promise, new Promise<void>((r) => options?.signal?.addEventListener("abort", () => r()))]);
      return fauxAssistantMessage(`RESULT-${name}`);
    }
    if (last.role === "user") {
      const spawn = /spawn: (\w+)/.exec(text)?.[1];
      if (spawn) return call("subagent", { agent: "tester", task: `WORK-${spawn}`, name: spawn });
      if (/raise: old_handoff/.test(text)) return call("old_handoff", {});
      if (/raise: question/.test(text)) return fauxAssistantMessage(askCall({ question: "Go on?", kind: "confirm" }), { stopReason: "toolUse" });
    }
    return fauxAssistantMessage("ok");
  };
  root = mkdtempSync(join(tmpdir(), "card-delivery-"));
  const start = () => startTestWolf({ root: root!, script: Array.from({ length: 60 }, () => step), hooks: { extensions: (rt) => [cardTools(rt)] } });
  tw = await start();
  mkdirSync(join(root, "agent", "agents"), { recursive: true });
  writeFileSync(join(root, "agent", "agents", "tester.md"), PROFILE);
  for (const n of names) await tw.submit(`spawn: ${n}`);
  return {
    finish: (n: string) => gates.get(n)!.resolve(),
    restart: async () => {
      await tw!.stop();
      tw = await start();
    },
  };
}

const home = () => tw!.client.getThread(tw!.home);
const cards = async () => ((await home()).pendingCards ?? []).map((p) => p.card.tool).sort();
const received = async (...markers: string[]) => {
  const texts = (await home()).messages.filter((m) => m.role === "user").map((m) => m.text);
  return markers.map((k) => texts.filter((t) => t.includes(k)).length);
};
const arrives = (...markers: string[]) => vi.waitFor(async () => expect(await received(...markers)).toEqual(markers.map(() => 1)), { timeout: 5000 });
const idle = () => vi.waitFor(async () => expect((await home()).status).not.toBe("busy"), { timeout: 5000 });
const childrenDone = () =>
  vi.waitFor(async () => expect((await tw!.client.listChildren!(tw!.home)).map((c) => c.state)).not.toContain("running"), { timeout: 5000 });
const yes = async (tool: string) => {
  const card = (await home()).pendingCards!.find((p) => p.card.tool === tool)!;
  await answerPaged(tw!.client, tw!.home, card.callId, { confirm: { value: true } });
};
const settle = () => new Promise((r) => setTimeout(r, 300));

describe("sub-agent results and an open card", () => {
  it("are delivered, once each, while a card that survives a message waits, and the card stays answerable", async () => {
    const w = await boot(["alpha", "beta"]);
    await tw!.submit("raise: old_handoff");
    w.finish("alpha");
    await arrives("RESULT-alpha");
    await idle();
    expect(await cards()).toEqual(["thread_open"]);
    w.finish("beta");
    await yes("thread_open");
    await arrives("RESULT-alpha", "RESULT-beta");
    await vi.waitFor(async () => expect(await cards()).toEqual([]));
    await idle();
    expect(await received("RESULT-alpha", "RESULT-beta")).toEqual([1, 1]);
  }, 20_000);

  it("wait for a card a message would close, also over a restart, and do not wait for the surviving one beside it", async () => {
    const w = await boot(["alpha"]);
    await tw!.submit("raise: old_handoff");
    await tw!.submit("raise: question");
    type Submit = (text: string, whenBusy: "steer", refs: [], opts: { origin: "agent" }) => Promise<unknown>;
    const server = tw!.wolf.server as unknown as { registry: { d: { threads: Map<string, { submit: Submit }> } } };
    await server.registry.d.threads.get(tw!.home)!.submit("NOTICE from another thread", "steer", [], { origin: "agent" });
    w.finish("alpha");
    await childrenDone();
    await settle();
    await w.restart();
    await settle();
    expect(await received("RESULT-alpha", "NOTICE")).toEqual([0, 0]);
    expect(await cards()).toEqual(["ask", "thread_open"]);
    await yes("ask");
    await arrives("RESULT-alpha", "NOTICE");
    expect(await cards()).toEqual(["thread_open"]);
  }, 30_000);
});
