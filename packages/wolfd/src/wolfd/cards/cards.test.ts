/** Ask card end to end over /v1: real pi-durable turns, scripted model (no LLM). */
import { wolfApi, type WolfApi } from "../testing/v1-helpers.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { oldAnswer, oldCompaction, oldReply, oldResult, oldUser, writeHistory } from "../testing/old-history.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineExtension, defineTool, type Extension } from "@earendil-works/pi-durable";
import type { Card } from "@wolfpack/protocol";
import { Type } from "@wolfpack/engine/extension";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { cardResult, createCardGuardExtension } from "@wolfpack/engine/turn/cards.js";
import { askCall, answerPaged, plainCall, plainCardExtension } from "../testing/test-ask-call.js";
import { fauxAssistantMessage, fauxToolCall } from "../testing/scripted-model.js";
import type { ExtensionRuntime } from "../run.js";
import { WolfServer } from "../server.js";
import { startTestWolf, type TestWolf, type TestWolfOptions } from "../testing/test-wolf.js";

let tw: TestWolf | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
});

const lastUserText = (context: { messages: { role: string; content: unknown }[] }): string => {
  const u = context.messages.filter((m) => m.role === "user").at(-1);
  return typeof u?.content === "string" ? u.content : JSON.stringify(u?.content);
};

// wolfd installs ask and the card guard itself (run.ts).
const wolfWithAsk = (script: TestWolfOptions["script"], more: Extension[] = []) =>
  startTestWolf({ script, hooks: { extensions: (rt) => [plainCardExtension(rt), ...more] } });
const toolUse = (...calls: ReturnType<typeof fauxToolCall>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });
const drain = async (w: TestWolf) => {
  for await (const _ of w.client.watchTurn(w.home));
};

describe("ask card (tool-raised, two-turn)", () => {
  it("free-text: tool raises a card -> turn ends complete -> needs-you -> answer starts the next turn -> idle", async () => {
    let seen = "";
    tw = await wolfWithAsk([
      toolUse(askCall({ question: "Which branch?", details: "for the release" })),
      (context) => {
        seen = lastUserText(context as never);
        return fauxAssistantMessage("Shipping from main.");
      },
    ]);
    const home = tw.home;
    expect((await tw.client.listThreads("testwolf"))[0].status).toBe("idle");

    const events = await tw.submit("release it");
    expect(events.at(-1)).toMatchObject({ type: "turn-end", reason: "complete" });
    expect(tw.scripted.faux.state.callCount).toBe(1); // terminate: no second model request

    const detail = await tw.client.getThread(home);
    expect(detail.busy).toBe(false);
    expect(detail.status).toBe("needs-you");
    expect(detail.pendingCards).toHaveLength(1);
    const pending = detail.pendingCards![0];
    expect(pending.card).toMatchObject({ tool: "ask", fields: [{ id: "answer", kind: "free-text", label: "Which branch?", description: "for the release" }] });
    expect((await tw.client.listThreads("testwolf"))[0].status).toBe("needs-you");
    expect(await tw.client.v1.wolves.listCards({ path: { name: "testwolf" } }).then((r) => r.cards)).toEqual([pending]);
    const call = detail.messages.at(-1)!.tools![0];
    expect(call).toMatchObject({ name: "ask", callId: pending.callId, card: pending.card });
    expect(call.answer).toBeUndefined();

    const ack = await answerPaged(tw.client, home, pending.callId, { answer: { value: "main" } });
    expect(ack.disposition).toBe("started");
    await drain(tw);

    expect(seen).toContain("- Q1 Which branch?: main");
    expect(seen).toContain(pending.callId);
    const after = await tw.client.getThread(home);
    expect(after.status).toBe("idle");
    expect(after.pendingCards).toBeUndefined();
    const answered = after.messages.flatMap((m) => m.tools ?? []).find((t) => t.callId === pending.callId)!;
    expect(answered.answer).toEqual({ answer: { value: "main" } });
    expect(answered.result).toBe("main");
    expect(after.messages.at(-1)).toMatchObject({ role: "assistant", text: "Shipping from main." });
    expect(after.messages.filter((m) => m.role === "user").map((m) => m.text)).toEqual(["release it"]);
    expect(await tw.client.v1.wolves.listCards({ path: { name: "testwolf" } }).then((r) => r.cards)).toEqual([]);
    await expect(answerPaged(tw.client, home, pending.callId, { answer: { value: "again" } })).rejects.toMatchObject({ code: "not_found" });
  });

  it("single: validates answers against the options; an Other answer is accepted", async () => {
    tw = await wolfWithAsk([
      toolUse(plainCall({ question: "Pick", options: [{ label: "A (Recommended)", value: "a" }, { label: "B" }] })),
      fauxAssistantMessage("ok"),
    ]);
    await tw.submit("go");
    const [p] = (await tw.client.getThread(tw.home)).pendingCards!;
    expect(p.card.fields[0]).toMatchObject({
      kind: "single",
      options: [
        { label: "A (Recommended)", value: "a" },
        { label: "B", value: "B" },
      ],
    });

    const invalid: Record<string, { value: string; other?: boolean }>[] = [
      {},
      { answer: { value: "zzz" } },
      { answer: { value: "  ", other: true } },
      { answer: { value: "a" }, extra: { value: "x" } },
    ];
    for (const bad of invalid) {
      await expect(answerPaged(tw.client, tw.home, p.callId, bad)).rejects.toMatchObject({ code: "invalid_request" });
    }
    expect((await tw.client.getThread(tw.home)).status).toBe("needs-you"); // rejected answers change nothing

    await answerPaged(tw.client, tw.home, p.callId, { answer: { value: "something else", other: true } });
    await drain(tw);
    const done = await tw.client.getThread(tw.home);
    expect(done.status).toBe("idle");
    expect(done.messages.flatMap((m) => m.tools ?? [])[0].answer).toEqual({ answer: { value: "something else", other: true } });
  });

  it("rejects `other` on a free-text field and on a single field with allowOther:false; unknown callId is 404", async () => {
    const strict: Card = { tool: "strict", fields: [{ id: "x", kind: "single", label: "x?", allowOther: false, options: [{ label: "yes", value: "yes" }] }] };
    const raiser = defineExtension({
      name: "raiser",
      tools: [
        defineTool({
          name: "raise_strict",
          description: "raise",
          parameters: { type: "object" as const, properties: {}, required: [] },
          async execute() {
            return cardResult(strict);
          },
        }),
      ],
    });
    tw = await wolfWithAsk([toolUse(fauxToolCall("raise_strict", {})), toolUse(plainCall({ question: "free?" }))], [raiser]);
    await tw.submit("one");
    const [strictP] = (await tw.client.getThread(tw.home)).pendingCards!;
    await expect(answerPaged(tw.client, tw.home, strictP.callId, { x: { value: "mine", other: true } })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(answerPaged(tw.client, tw.home, "no-such-call", { x: { value: "yes" } })).rejects.toMatchObject({ code: "not_found" });
    await answerPaged(tw.client, tw.home, strictP.callId, { x: { value: "yes" } });
    await drain(tw);
    const [freeP] = (await tw.client.getThread(tw.home)).pendingCards!;
    expect(freeP.card.fields[0].kind).toBe("free-text");
    await expect(answerPaged(tw.client, tw.home, freeP.callId, { answer: { value: "t", other: true } })).rejects.toMatchObject({ code: "invalid_request" });
    expect((await tw.client.getThread(tw.home)).status).toBe("needs-you");
  });

  it("any durable tool can raise a card through the control channel (card result + terminate)", async () => {
    const confirm = defineExtension({
      name: "raiser",
      tools: [
        defineTool({
          name: "raise",
          description: "raise a card",
          parameters: { type: "object" as const, properties: {}, required: [] },
          async execute() {
            return cardResult({ tool: "raise", title: "T", fields: [{ id: "x", kind: "free-text", label: "x?" }] });
          },
        }),
      ],
    });
    tw = await startTestWolf({ script: [toolUse(fauxToolCall("raise", {}))], hooks: { extensions: [confirm] } });
    const events = await tw.submit("do it");
    expect(events.at(-1)).toMatchObject({ type: "turn-end", reason: "complete" });
    const d = await tw.client.getThread(tw.home);
    expect(d.status).toBe("needs-you");
    expect(d.pendingCards![0].card.title).toBe("T");
  });

  it("a card beside another tool in the same round still ends the run (no second model request)", async () => {
    let echoed = 0;
    const echo = defineExtension({
      name: "echo",
      tools: [
        defineTool({
          name: "echo",
          description: "echo",
          parameters: { type: "object" as const, properties: {}, required: [] },
          async execute() {
            echoed++;
            return { output: [{ type: "text" as const, text: "echoed" }] };
          },
        }),
      ],
    });
    tw = await wolfWithAsk([toolUse(plainCall({ question: "Q" }), fauxToolCall("echo", {})), fauxAssistantMessage("must not run")], [echo]);
    const events = await tw.submit("go");
    expect(events.at(-1)).toMatchObject({ type: "turn-end", reason: "complete" });
    expect(echoed).toBe(1);
    expect(tw.scripted.faux.state.callCount).toBe(1);
    const d = await tw.client.getThread(tw.home);
    expect(d.status).toBe("needs-you");
    expect(d.pendingCards).toHaveLength(1);
  });

  describe("sibling cards of one turn", () => {
    const twoCards = () => wolfWithAsk([toolUse(plainCall({ question: "Q1" }), plainCall({ question: "Q2" })), fauxAssistantMessage("ok")]);

    it("no turn until the last is answered; the held answer is visible and changeable; the turn lists both in raise order", async () => {
      let seen = "";
      tw = await wolfWithAsk([
        toolUse(plainCall({ question: "Q1" }), plainCall({ question: "Q2" })),
        (context) => {
          seen = lastUserText(context as never);
          return fauxAssistantMessage("ok");
        },
      ]);
      await tw.submit("go");
      const cards = (await tw.client.getThread(tw.home)).pendingCards!;
      expect(cards).toHaveLength(2);
      // Answer the SECOND first: raise order still wins in the model's message.
      expect((await answerPaged(tw.client, tw.home, cards[1].callId, { answer: { value: "two-draft" } })).disposition).toBe("queued");
      expect(tw.scripted.faux.state.callCount).toBe(1);
      let d = await tw.client.getThread(tw.home);
      expect(d.status).toBe("needs-you");
      expect(d.pendingCards!.map((p) => p.heldAnswer)).toEqual([undefined, { answer: { value: "two-draft" } }]);
      expect((await answerPaged(tw.client, tw.home, cards[1].callId, { answer: { value: "two" } })).disposition).toBe("queued"); // changed
      expect((await tw.client.getThread(tw.home)).pendingCards![1].heldAnswer).toEqual({ answer: { value: "two" } });
      expect((await answerPaged(tw.client, tw.home, cards[0].callId, { answer: { value: "one" } })).disposition).toBe("started");
      await drain(tw);
      expect(seen.indexOf("- Q1: one")).toBeGreaterThan(-1);
      expect(seen.indexOf("- Q2: two")).toBeGreaterThan(seen.indexOf("- Q1: one"));
      d = await tw.client.getThread(tw.home);
      expect(d.status).toBe("idle");
      expect(d.messages.flatMap((m) => m.tools ?? []).map((t) => t.answer)).toEqual([{ answer: { value: "one" } }, { answer: { value: "two" } }]);
    });

    it("a plain submit supersedes pending cards and clears held answers; a later answer is 404", async () => {
      tw = await twoCards();
      await tw.submit("go");
      const cards = (await tw.client.getThread(tw.home)).pendingCards!;
      await answerPaged(tw.client, tw.home, cards[0].callId, { answer: { value: "one" } }); // held
      tw.scripted.faux.appendResponses([fauxAssistantMessage("never mind then")]);
      await tw.submit("skip those, do X instead");
      const d = await tw.client.getThread(tw.home);
      expect(d.status).toBe("idle");
      expect(d.pendingCards).toBeUndefined();
      expect(await tw.client.v1.wolves.listCards({ path: { name: "testwolf" } }).then((r) => r.cards)).toEqual([]);
      const calls = d.messages.flatMap((m) => m.tools ?? []);
      expect(calls.map((c) => [c.dismissed, c.answer])).toEqual([
        [true, undefined],
        [true, undefined],
      ]);
      for (const c of cards)
        await expect(answerPaged(tw.client, tw.home, c.callId, { answer: { value: "late" } })).rejects.toMatchObject({ code: "not_found" });
    });
  });

  /** A wolf whose first turn raises an ask card and then waits on a gated sibling tool: the turn is still running with the card pending. */
  const gatedAsk = async (rest: Parameters<typeof wolfWithAsk>[0], questions = 1) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = defineExtension({
      name: "gate",
      tools: [
        defineTool({
          name: "gate",
          description: "wait",
          parameters: { type: "object" as const, properties: {}, required: [] },
          async execute() {
            await gate;
            return { output: [{ type: "text" as const, text: "open" }] };
          },
        }),
      ],
    });
    const asks = Array.from({ length: questions }, (_, i) => plainCall({ question: `Q${i}` }));
    tw = await wolfWithAsk([toolUse(...asks, fauxToolCall("gate", {})), ...rest], [slow]);
    await tw.client.submit(tw.home, "go", { whenBusy: "reject" });
    const w = tw;
    // The turn stays open on the gated sibling while the cards are already pending.
    await vi.waitFor(async () => expect((await w.client.getThread(w.home)).pendingCards).toHaveLength(questions));
    const detail = await tw.client.getThread(tw.home);
    expect(detail.busy).toBe(true);
    return { release, cards: detail.pendingCards! };
  };

  it("a card superseded mid-turn stays closed until a new card reuses its call id: that one is open, survives a restart and can be answered", async () => {
    const root = mkdtempSync(join(tmpdir(), "cards-reuse-"));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const slow = defineExtension({
      name: "gate",
      tools: [
        defineTool({
          name: "gate",
          description: "wait",
          parameters: { type: "object" as const, properties: {}, required: [] },
          async execute() {
            await held;
            return { output: [{ type: "text" as const, text: "open" }] };
          },
        }),
      ],
    });
    const ask = { ...plainCall({ question: "q" }), id: "call_0" };
    const ok = fauxAssistantMessage("ok");
    const start = (script: TestWolfOptions["script"]) => startTestWolf({ root, script, hooks: { extensions: (rt) => [plainCardExtension(rt), slow] } });
    const open = async () => ((await tw!.client.getThread(tw!.home)).pendingCards ?? []).map((c) => c.callId);
    const stored = () => readFileSync(join(root, "den", "superseded", `${encodeURIComponent(tw!.home)}.json`), "utf8");
    try {
      tw = await start([toolUse(ask, fauxToolCall("gate", {})), toolUse(ask), ok]);
      await tw.client.submit(tw.home, "go", { whenBusy: "reject" });
      await vi.waitFor(async () => expect(await open()).toEqual(["call_0"]));
      await tw.client.submit(tw.home, "actually do this", { whenBusy: "followUp" });
      expect(await open()).toEqual([]);
      const before = stored();
      release();
      await vi.waitFor(async () => expect(await open()).toEqual(["call_0"]));
      // Nothing is written when the new card is raised, so a stop at any point after its entry leaves this state.
      expect(stored()).toBe(before);
      await tw.stop();
      tw = await start([ok]);
      expect(await open()).toEqual(["call_0"]);
      await answerPaged(tw.client, tw.home, "call_0", { answer: { value: "yes" } });
      await drain(tw);
      expect(await open()).toEqual([]);
    } finally {
      await tw?.stop();
      tw = undefined;
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("answering while a turn runs is accepted (steered), not 409; the model gets it in the same turn", async () => {
    let seen = "";
    const g = await gatedAsk([
      (context) => {
        seen = lastUserText(context as never);
        return fauxAssistantMessage("done");
      },
    ]);
    expect(g.cards).toHaveLength(1);
    const ack = await answerPaged(tw!.client, tw!.home, g.cards[0].callId, { answer: { value: "blue" } });
    expect(["steered", "queued"]).toContain(ack.disposition);
    expect((await tw!.client.getThread(tw!.home)).pendingCards).toBeUndefined();
    g.release();
    await drain(tw!);
    const d = await tw!.client.getThread(tw!.home);
    expect(d.status).toBe("idle");
    expect(seen).toContain("blue");
    expect(d.messages.flatMap((m) => m.tools ?? []).find((t) => t.callId === g.cards[0].callId)).toMatchObject({ answer: { answer: { value: "blue" } } });
    await expect(answerPaged(tw!.client, tw!.home, g.cards[0].callId, { answer: { value: "x" } })).rejects.toMatchObject({ code: "not_found" });
  });

  it("skipping while a turn runs is accepted and the model is told", async () => {
    let seen = "";
    const g = await gatedAsk([
      (context) => {
        seen = lastUserText(context as never);
        return fauxAssistantMessage("done");
      },
    ]);
    const ack = await tw!.client.cards.skip(tw!.home, g.cards[0].callId);
    expect(["steered", "queued"]).toContain(ack.disposition);
    g.release();
    await drain(tw!);
    expect((await tw!.client.getThread(tw!.home)).status).toBe("idle");
    expect(seen).toContain("skipped");
  });

  it("a held sibling answer still works mid-turn: ack queued, delivered once the last sibling is answered", async () => {
    let seen = "";
    const g = await gatedAsk(
      [
        (context) => {
          seen = lastUserText(context as never);
          return fauxAssistantMessage("done");
        },
      ],
      2,
    );
    expect(g.cards).toHaveLength(2);
    const first = await answerPaged(tw!.client, tw!.home, g.cards[0].callId, { answer: { value: "one" } });
    expect(first.disposition).toBe("queued");
    expect((await tw!.client.getThread(tw!.home)).pendingCards!.find((c) => c.callId === g.cards[0].callId)).toMatchObject({
      heldAnswer: { answer: { value: "one" } },
    });
    await answerPaged(tw!.client, tw!.home, g.cards[1].callId, { answer: { value: "two" } });
    g.release();
    await drain(tw!);
    expect((await tw!.client.getThread(tw!.home)).status).toBe("idle");
    expect(seen).toContain("one");
    expect(seen).toContain("two");
  });

  it("a chat message mid-turn supersedes the card at once; a later answer is 404", async () => {
    const g = await gatedAsk([fauxAssistantMessage("done")]);
    const settled: string[] = [];
    await tw!.client.submit(tw!.home, "actually do this", { whenBusy: "followUp" });
    // Immediately, while the gated tool is still running and the engine has not placed the message (an owner Steer now cuts the tool instead; a queued follow-up holds this window).
    const d = await tw!.client.getThread(tw!.home);
    expect(d.busy).toBe(true);
    expect(d.pendingCards).toBeUndefined();
    expect(await tw!.client.v1.wolves.listCards({ path: { name: "testwolf" } }).then((r) => r.cards)).toEqual([]);
    await expect(answerPaged(tw!.client, tw!.home, g.cards[0].callId, { answer: { value: "x" } })).rejects.toMatchObject({ code: "not_found" });
    // dismissing the superseded card from the composer is a no-op, never an error
    await expect(tw!.client.cards.skip(tw!.home, g.cards[0].callId)).resolves.toMatchObject({ disposition: "queued" });
    void settled;
    g.release();
    await drain(tw!);
    const end = await tw!.client.getThread(tw!.home);
    expect(end.status).toBe("idle");
    expect(end.messages.flatMap((m) => m.tools ?? []).find((t) => t.callId === g.cards[0].callId)).toMatchObject({ dismissed: true });
  });

  it("a concurrent double answer for the same card starts exactly one turn", async () => {
    tw = await wolfWithAsk([toolUse(plainCall({ question: "Q" })), fauxAssistantMessage("ok")]);
    await tw.submit("go");
    const [p] = (await tw.client.getThread(tw.home)).pendingCards!;
    const results = await Promise.allSettled([
      answerPaged(tw.client, tw.home, p.callId, { answer: { value: "a" } }),
      answerPaged(tw.client, tw.home, p.callId, { answer: { value: "b" } }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toMatchObject({ code: "not_found" });
    await drain(tw);
    expect(tw.scripted.faux.state.callCount).toBe(2);
  });

  it("a reconnecting wolfd re-derives pending cards from the durable transcript (CardTracker.reset)", async () => {
    tw = await wolfWithAsk([toolUse(plainCall({ question: "Q1", options: [{ label: "x" }] })), fauxAssistantMessage("ok")]);
    await tw.submit("go");
    const before = await tw.client.getThread(tw.home);
    expect(before.pendingCards).toHaveLength(1);
    // A second server attaches to the same engine conversation: its tracker is rebuilt from the snapshot's entries.
    const second = new WolfServer({ name: "testwolf", conversation: tw.wolf.conversation });
    await second.attach();
    const url = await second.listen();
    try {
      const c2 = wolfApi(url);
      const d = await c2.getThread(tw.home);
      expect(d.status).toBe("needs-you");
      expect(d.pendingCards).toEqual(before.pendingCards);
      expect(await c2.v1.wolves.listCards({ path: { name: "testwolf" } }).then((r) => r.cards)).toEqual(before.pendingCards);
      await c2.cards.answer(tw.home, before.pendingCards![0].callId, { answer: { value: "x" } });
      for await (const _ of c2.watchTurn(tw.home));
      expect((await c2.getThread(tw.home)).status).toBe("idle");
    } finally {
      await second.close();
    }
  });

  it("a restart leaves open exactly the cards that were open, also one from before what memory holds and two compactions", async () => {
    const root = mkdtempSync(join(tmpdir(), "cards-history-"));
    const ask = (...questions: string[]) => toolUse(...questions.map((question) => plainCall({ question })));
    const step: TestWolfOptions["script"][number] = (context) => {
      if (JSON.stringify(context.messages.filter((m) => m.role === "system")).includes("You are the sub-agent")) return ask("child");
      const said = JSON.stringify(context.messages.at(-1));
      if (context.messages.at(-1)!.role !== "user") return fauxAssistantMessage("ok");
      if (said.includes("ASK-ONE")) return ask("replaced");
      if (said.includes("ASK-MANY")) return ask(...Array.from({ length: 52 }, (_, i) => `F${i}`));
      if (said.includes("ASK-OPEN")) return ask("open");
      if (said.includes("SPAWN"))
        return toolUse(
          fauxToolCall("subagent", {
            agent: "tester",
            task: "ask",
            name: "kid",
          }),
        );
      return fauxAssistantMessage("ok");
    };
    const boot = () =>
      startTestWolf({
        root,
        script: Array.from({ length: 20 }, () => step),
        hooks: { extensions: (rt) => [plainCardExtension(rt)] },
      });
    try {
      tw = await boot();
      mkdirSync(join(root, "agent", "agents"), { recursive: true });
      writeFileSync(join(root, "agent", "agents", "tester.md"), "---\nname: tester\ndescription: t\nmodel: fast\ntools: plain_card\n---\n\nTest.\n");
      const row = cardResult({
        tool: "thread_open",
        fields: [{ id: "answer", kind: "free-text", label: "Open it?" }],
      }).details;
      await writeHistory(tw, async (append) => {
        const first = await append(oldUser("start"));
        for (const id of ["old-open", "old-answered", "old-skipped"]) {
          await append(oldReply([{ type: "toolCall", id, name: "thread_open", arguments: {} }]));
          await append(oldResult(id, "thread_open", "asked", row));
        }
        await append(
          oldAnswer([
            { callId: "old-answered", answers: { answer: { value: "yes" } } },
            { callId: "old-skipped", answers: {}, skipped: true },
          ]),
        );
        await append(oldCompaction("one", first));
        let last = first;
        for (let t = 0; t < 1100; t++) {
          last = await append(oldUser(`u${t}`));
          await append(oldReply([{ type: "text", text: `a${t}` }]));
        }
        await append(oldCompaction("two", last));
      });
      await tw.stop();

      tw = await boot();
      const open = async (thread: string) => ((await tw!.client.getThread(thread)).pendingCards ?? []).map((c) => c.callId);
      const run = async (thread: string, text: string) => {
        await tw!.client.submit(thread, text, { whenBusy: "reject" });
        for await (const _ of tw!.client.watchTurn(thread));
      };
      await run(tw.home, "ASK-ONE");
      await run(tw.home, "never mind");
      const feature = await tw.client.createThread!("testwolf", {
        kind: "feature",
        workItemId: "work-wolfpack-card0001",
      });
      await run(feature.id, "ASK-MANY");
      (
        tw.wolf.server as unknown as {
          closeFeatureThreads(i: string[]): string[];
        }
      ).closeFeatureThreads(["work-wolfpack-card0001"]);
      for (const id of (await open(feature.id)).slice(0, 51)) await tw.client.cards.skip(feature.id, id);
      const parent = await tw.client.createThread!("testwolf", {
        kind: "feature",
        workItemId: "work-wolfpack-card0002",
      });
      await run(parent.id, "SPAWN");
      await vi.waitFor(async () => expect(await open(parent.id)).toHaveLength(1));
      await run(tw.home, "ASK-OPEN");
      const threads = [tw.home, feature.id, parent.id];
      const before = await Promise.all(threads.map(open));
      expect(before.map((c) => c.length)).toEqual([2, 1, 1]);
      expect(before[0]![0]).toBe("old-open");
      await tw.stop();

      tw = await boot();
      expect(await Promise.all(threads.map(open))).toEqual(before);
      for (const id of before[0]!) await tw.client.cards.skip(tw.home, id);
      for await (const _ of tw.client.watchTurn(tw.home));
      expect(await open(tw.home)).toEqual([]);
    } finally {
      await tw?.stop();
      tw = undefined;
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("a card tool in a loaded (adapted) extension is auto-detected by the guard", async () => {
    const mk = (rt: ExtensionRuntime) =>
      adaptToDurable(
        {
          name: "loaded-ask",
          tools: [
            {
              name: "loaded_ask",
              description: "ask",
              raisesCard: true,
              parameters: Type.Object({}),
              async execute() {
                return { content: [{ type: "text", text: "asked" }], card: { tool: "loaded_ask", fields: [{ id: "a", kind: "free-text", label: "a?" }] } };
              },
            },
          ],
        },
        { wolfDen: rt.den, wolfName: "testwolf", onCardTool: rt.onCardTool },
      );
    const plain = defineExtension({
      name: "plain",
      tools: [
        defineTool({
          name: "plain",
          description: "p",
          parameters: { type: "object" as const, properties: {}, required: [] },
          async execute() {
            return { output: [{ type: "text" as const, text: "p" }] };
          },
        }),
      ],
    });
    tw = await startTestWolf({
      script: [toolUse(fauxToolCall("loaded_ask", {}), fauxToolCall("plain", {})), fauxAssistantMessage("must not run")],
      hooks: { extensions: (rt) => [mk(rt), plain] },
    });
    await tw.submit("go");
    expect(tw.scripted.faux.state.callCount).toBe(1);
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1);
  });

  it("an erroring card tool does not terminate the round: the model sees the error and continues", async () => {
    const mk = (rt: ExtensionRuntime) =>
      adaptToDurable(
        {
          name: "bad-ask",
          tools: [
            {
              name: "bad_ask",
              description: "ask",
              raisesCard: true,
              parameters: Type.Object({}),
              async execute() {
                return { content: [{ type: "text", text: "boom" }], isError: true };
              },
            },
          ],
        },
        { wolfDen: rt.den, wolfName: "testwolf", onCardTool: rt.onCardTool },
      );
    tw = await startTestWolf({ script: [toolUse(fauxToolCall("bad_ask", {})), fauxAssistantMessage("recovered")], hooks: { extensions: (rt) => [mk(rt)] } });
    await tw.submit("go");
    expect(tw.scripted.faux.state.callCount).toBe(2);
    const d = await tw.client.getThread(tw.home);
    expect(d.status).toBe("idle");
    expect(d.messages.at(-1)!.text).toContain("recovered");
  });

  it("card tool registries are per guard: a same-named tool registered on one guard is not a card tool for another", () => {
    const a = createCardGuardExtension();
    const b = createCardGuardExtension();
    const ext = {
      name: "x",
      tools: [
        {
          name: "same",
          description: "d",
          raisesCard: true,
          parameters: Type.Object({}),
          async execute() {
            return { content: [] };
          },
        },
      ],
    };
    adaptToDurable(ext, { wolfDen: tmpdir(), wolfName: "w", onCardTool: a.register });
    expect(a.isCardTool("same")).toBe(true);
    expect(b.isCardTool("same")).toBe(false);
    expect(createCardGuardExtension(["native"]).isCardTool("native")).toBe(true);
  });
});

describe("cards closed without a transcript entry", () => {
  let root = "";
  afterEach(async () => {
    await tw?.stop();
    tw = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  const step: TestWolfOptions["script"][number] = (context) => {
    const child = JSON.stringify(context.messages.filter((m) => m.role === "system")).includes("You are the sub-agent");
    const last = context.messages.at(-1)!;
    const said = last.role === "user" ? JSON.stringify(last.content) : "";
    const ask = (question: string) => toolUse(plainCall({ question }));
    if (child) return said.includes("ASK-FIRST") ? ask("first") : said.includes("ASK-AGAIN") ? ask("again") : fauxAssistantMessage("ok");
    if (said.includes("DO-SPAWN")) return toolUse(fauxToolCall("subagent", { agent: "tester", task: "ASK-FIRST", name: "kid" }));
    if (said.includes("DO-STOP")) return toolUse(fauxToolCall("subagent_stop", { name: "kid" }));
    if (said.includes("DO-RESUME")) return toolUse(fauxToolCall("subagent_message", { name: "kid", message: "ASK-AGAIN" }));
    return fauxAssistantMessage("ok");
  };
  const boot = () => startTestWolf({ root, script: Array.from({ length: 40 }, () => step), hooks: { extensions: (rt) => [plainCardExtension(rt)] } });
  const restart = async () => {
    await tw!.stop();
    tw = await boot();
  };
  const open = async (thread: string) => ((await tw!.client.getThread(thread)).pendingCards ?? []).map((c) => c.callId);
  const say = async (thread: string, text: string) => {
    await tw!.client.submit(thread, text, { whenBusy: "reject" });
    for await (const _ of tw!.client.watchTurn(thread));
  };
  const closed = (thread: string) => join(tw!.wolf.config.den, "superseded", `${encodeURIComponent(thread)}.json`);
  const close = (workItem: string) => (tw!.wolf.server as unknown as { closeFeatureThreads(i: string[]): string[] }).closeFeatureThreads([workItem]);

  async function waitingKid() {
    root = mkdtempSync(join(tmpdir(), "cards-closed-"));
    tw = await boot();
    mkdirSync(join(root, "agent", "agents"), { recursive: true });
    writeFileSync(join(root, "agent", "agents", "tester.md"), "---\nname: tester\ndescription: t\nmodel: fast\ntools: plain_card\n---\n\nTest.\n");
    const parent = (await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-card0003" })).id;
    await say(parent, "DO-SPAWN");
    await vi.waitFor(async () => expect(await open(parent)).toHaveLength(1));
    const kid = (await tw.client.listThreads("testwolf", { all: true })).find((t) => t.title === "kid")!.id;
    return { parent, kid, card: (await open(kid))[0]! };
  }
  const both = async (a: string, b: string) => [await open(a), await open(b)];

  it("a closed sub-agent has no open card after a restart, also one closed before closes were stored", async () => {
    const { parent, kid } = await waitingKid();
    await say(parent, "DO-STOP");
    close("work-wolfpack-card0003");
    await vi.waitFor(async () => expect(await both(kid, parent)).toEqual([[], []]));
    await restart();
    expect(await both(kid, parent)).toEqual([[], []]);
    await tw!.stop();
    // No stored close: what a close from before this change left behind.
    rmSync(join(root, "den", "superseded"), { recursive: true, force: true });
    tw = await boot();
    expect(await both(kid, parent)).toEqual([[], []]);
  }, 60_000);

  it("a stopped and resumed sub-agent does not get its old card back and can raise a new one", async () => {
    const { parent, kid, card } = await waitingKid();
    await say(parent, "DO-STOP");
    await say(parent, "DO-RESUME");
    await vi.waitFor(async () => expect(await open(kid)).toEqual([expect.not.stringMatching(card)]));
    const next = await open(kid);
    await restart();
    expect(await both(kid, parent)).toEqual([next, next]);
    await answerPaged(tw!.client, kid, next[0]!, { answer: { value: "yes" } });
    await vi.waitFor(async () => expect(await both(kid, parent)).toEqual([[], []]));
  }, 60_000);

  it("a sub-agent that is only not running after a restart keeps its question, which can be answered", async () => {
    const { parent, kid, card } = await waitingKid();
    await restart();
    expect(await both(kid, parent)).toEqual([[card], [card]]);
    await answerPaged(tw!.client, kid, card, { answer: { value: "yes" } });
    await vi.waitFor(async () => expect(await both(kid, parent)).toEqual([[], []]));
  }, 60_000);

  it("a close stored by call id alone still keeps its card closed", async () => {
    root = mkdtempSync(join(tmpdir(), "cards-closed-"));
    const start = () => startTestWolf({ root, script: [toolUse(plainCall({ question: "q" }))], hooks: { extensions: (rt) => [plainCardExtension(rt)] } });
    tw = await start();
    const feature = (await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-card0006" })).id;
    await say(feature, "ask");
    const [card] = await open(feature);
    await tw.stop();
    mkdirSync(join(root, "den", "superseded"), { recursive: true });
    writeFileSync(join(root, "den", "superseded", `${encodeURIComponent(feature)}.json`), JSON.stringify({ [card!]: { pagesDone: 0 } }));
    tw = await start();
    expect(await open(feature)).toEqual([]);
  }, 60_000);

  it("deleting a thread removes its stored closes", async () => {
    root = mkdtempSync(join(tmpdir(), "cards-closed-"));
    tw = await startTestWolf({ root, script: [toolUse(plainCall({ question: "q" }))], hooks: { extensions: (rt) => [plainCardExtension(rt)] } });
    const feature = (await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-card0004" })).id;
    await say(feature, "ask");
    close("work-wolfpack-card0004");
    await tw.client.cards.skip(feature, (await open(feature))[0]!);
    expect(existsSync(closed(feature))).toBe(true);
    await fetch(`${tw.url}/v1/threads/${encodeURIComponent(feature)}`, { method: "DELETE" });
    expect(existsSync(closed(feature))).toBe(false);
  });
});
