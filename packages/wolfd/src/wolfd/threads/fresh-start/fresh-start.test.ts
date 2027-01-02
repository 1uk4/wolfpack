/** POST /v1/threads/:id/fresh-start on a real engine with a scripted model: what stays, what is refused, what is added. */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import type { Card, ThreadMessage } from "@wolfpack/protocol";
import { aggregate, readLedger } from "@wolfpack/usage";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../../http-error.js";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../testing/scripted-model.js";
import { answerPaged, askCall } from "../../testing/test-ask-call.js";
import { startTestWolf, type TestWolf, type TestWolfOptions } from "../../testing/test-wolf.js";
import { ThreadRuntime } from "../thread.js";

let tw: TestWolf | undefined;
const roots: string[] = [];
let release: (() => void) | undefined;
afterEach(async () => {
  release?.();
  release = undefined;
  await tw?.stop();
  tw = undefined;
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const PRICES = { version: "t", models: { "scripted-1": { input: 1e6, output: 1e6, cacheRead: 0, cacheWrite: 0 } } };

function script(seen: string[] = [], reply: FauxResponseStep = fauxAssistantMessage("OLD-REPLY")): FauxResponseStep[] {
  return Array.from({ length: 30 }, () => (context, options, state, model) => {
    seen.push(JSON.stringify(context));
    return typeof reply === "function" ? reply(context, options, state, model) : reply;
  });
}

function memory() {
  const flush = { run: async () => {} };
  const extension = adaptToDurable({ name: "memory-spy", hooks: { beforeCompact: () => flush.run() } }, { wolfDen: "/tmp/none", wolfName: "testwolf" });
  return { flush, extension };
}

const boot = async (opts: Partial<TestWolfOptions> = {}) =>
  (tw = await startTestWolf({ usagePriceOverride: PRICES, usageIngestDebounceMs: 10, script: script(), ...opts }));

const say = async (text: string) => void (await tw!.submit(text));
const fresh = (requestId = "r1", handoff = "THE-PAGE", id = tw!.home) => tw!.client.v1.threads.freshStart({ path: { id }, body: { handoff, requestId } });
const chat = async () => (await tw!.client.getThread(tw!.home)).messages;
const dividers = (messages: ThreadMessage[]) => messages.filter((m) => m.compaction);
const until = <T>(fn: () => Promise<T>) => vi.waitFor(fn, { timeout: 10_000 });
const gate = () => {
  const held = new Promise<void>((r) => (release = r));
  return held;
};
const restartable = () => {
  const root = mkdtempSync(join(tmpdir(), "fresh-start-"));
  roots.push(root);
  return root;
};

async function statistics() {
  const path = { id: tw!.home };
  const { messages: _m, lastEventId: _e, ...details } = await tw!.client.getThread(tw!.home);
  const ledger = readLedger(join(tw!.wolf.config.den, "usage-ledger"));
  return {
    cost: await tw!.client.v1.threads.cost({ path }),
    split: await tw!.client.v1.threads.costSplit({ path }),
    details: { ...details, status: undefined },
    usagePages: await (await fetch(`${tw!.url}/v1/wolves/testwolf/usage?machine=${ledger[0]!.machine}`)).json(),
    ledger,
    perModel: aggregate(ledger, "model"),
    perThread: aggregate(ledger, "thread"),
  };
}

describe("fresh start route", () => {
  it("keeps every statistic and the chat rows, adds one divider, and sends only the page afterwards, also after a restart", async () => {
    const root = restartable();
    const seen: string[] = [];
    await boot({ root, script: script(seen) });
    await say("OLD-ONE");
    await say("OLD-TWO");
    await until(async () => expect(readLedger(join(tw!.wolf.config.den, "usage-ledger"))).toHaveLength(2));
    // A restart rebuilds lastActiveAt from message times, a few ms before the live turn-end time, with or without a
    // clear. Restart first, so that what is compared below is the rebuilt value.
    const live = (await tw!.client.getThread(tw!.home)).lastActiveAt!;
    await tw!.stop();
    await boot({ root, script: script(seen) });
    const rebuilt = (await tw!.client.getThread(tw!.home)).lastActiveAt!;
    expect(Date.parse(live) - Date.parse(rebuilt)).toBeGreaterThan(0);
    const before = await statistics();
    const rows = await chat();
    const context = await tw!.client.v1.threads.context({ path: { id: tw!.home } });
    expect(before.cost.calls).toBe(2);

    await fresh();

    const divider = { role: "assistant", text: "", compaction: { reason: "fresh-start", summary: "THE-PAGE" } };
    await until(async () => expect(dividers(await chat())).toHaveLength(1));
    expect(await chat()).toMatchObject([...rows, divider]);
    expect(await statistics()).toEqual(before);
    const cleared = await tw!.client.v1.threads.context({ path: { id: tw!.home } });
    expect(cleared.compactions).toEqual(context.compactions);
    expect(cleared.tokens).toBeGreaterThan(500);
    await fresh("r2");
    expect((await tw!.client.v1.threads.context({ path: { id: tw!.home } })).tokens).toBe(cleared.tokens);

    await tw!.stop();
    await boot({ root, script: script(seen) });
    expect(await statistics()).toEqual(before);
    expect(await chat()).toMatchObject([...rows, divider, divider]);
    await say("NEW-QUESTION");
    expect(seen.at(-1)).toContain("THE-PAGE");
    expect(seen.at(-1)).toContain("NEW-QUESTION");
    expect(seen.at(-1)).not.toContain("OLD-");
  }, 30_000);

  it("clears once when the same request is repeated after a restart", async () => {
    const root = restartable();
    await boot({ root });
    await say("hello");
    await fresh();
    await tw!.stop();
    await boot({ root });
    await expect(fresh()).resolves.toEqual({ accepted: true });
    expect(dividers(await chat())).toHaveLength(1);
  }, 30_000);

  it("refuses a feature thread, an open question, a running turn and a running compaction, writing nothing", async () => {
    const held = gate();
    let mode: "ask" | "hang" | "summary" = "ask";
    const reply: FauxResponseStep = async (context) => {
      const last = JSON.stringify(context.messages.at(-1));
      if (mode === "ask" && last.includes("ASK-NOW")) return fauxAssistantMessage(askCall({ question: "Which?" }), { stopReason: "toolUse" });
      if (mode !== "ask") await held;
      return fauxAssistantMessage("ok");
    };
    await boot({ script: script([], reply), yaml: "compaction:\n  keepRecentTokens: 1\n" });
    const feature = await tw!.client.createThread("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    await expect(fresh("r1", "p", feature.id)).rejects.toMatchObject({ code: "invalid_request" });

    await say("hello");
    await say("ASK-NOW");
    await expect(fresh()).rejects.toMatchObject({ code: "busy", message: expect.stringContaining("Answer or skip the open question first.") });
    const [card] = (await tw!.client.getThread(tw!.home)).pendingCards!;
    await tw!.client.cards.skip(tw!.home, card!.callId);
    await until(async () => expect((await tw!.client.getThread(tw!.home)).status).toBe("idle"));

    mode = "summary";
    await tw!.client.v1.threads.compact({ path: { id: tw!.home }, body: {} });
    await expect(fresh()).rejects.toMatchObject({ code: "busy", message: expect.stringContaining("being compacted") });
    release!();
    await until(async () => expect((await tw!.client.v1.threads.context({ path: { id: tw!.home } })).compacting).toBe(false));

    const again = gate();
    mode = "hang";
    const running: FauxResponseStep = async () => {
      await again;
      return fauxAssistantMessage("ok");
    };
    tw!.scripted.faux.setResponses([running]);
    await tw!.client.submit(tw!.home, "long", { whenBusy: "reject" });
    await expect(fresh()).rejects.toMatchObject({ code: "busy", message: expect.stringContaining("still working") });
    expect(dividers(await chat()).filter((m) => m.compaction!.reason === "fresh-start")).toHaveLength(0);
  }, 30_000);

  it.each([
    ["a turn starts and is still running", "long", /still working/],
    ["a turn runs to its end", "quick", /moved on/],
    ["a question is asked", "ASK-NOW", /Answer or skip the open question first/],
    ["the memory cannot be saved", "fail", /memory couldn't be saved yet/],
  ])(
    "refuses and writes nothing when during the memory flush %s",
    async (_name, during, message) => {
      const { flush, extension } = memory();
      const held = gate();
      const reply: FauxResponseStep = async (context) => {
        const last = JSON.stringify(context.messages.at(-1));
        if (last.includes("long")) await held;
        if (last.includes("ASK-NOW")) return fauxAssistantMessage(askCall({ question: "Which?" }), { stopReason: "toolUse" });
        return fauxAssistantMessage("ok");
      };
      await boot({ script: script([], reply), hooks: { extensions: [extension] } });
      await say("hello");
      flush.run = async () => {
        if (during === "fail") throw new Error("disk full");
        if (during === "long") await tw!.client.submit(tw!.home, during, { whenBusy: "reject" });
        else await say(during);
      };
      await expect(fresh()).rejects.toMatchObject({ message: expect.stringMatching(message) });
      expect(dividers(await chat())).toHaveLength(0);
    },
    30_000,
  );

  it("lists running helpers, helpers with a question and settled ones after a restart on the page, and leaves them running", async () => {
    const root = restartable();
    const held = gate();
    const seen: string[] = [];
    const spawn = (name: string) => fauxToolCall("subagent", { agent: "worker", task: `CHILD-${name}`, name, cwd: join(tw!.root, "work") });
    let spawned = false;
    const reply: FauxResponseStep = async (context) => {
      const last = JSON.stringify(context.messages.at(-1));
      if (last.includes("SPAWN-NOW") && !spawned) {
        spawned = true;
        return fauxAssistantMessage([spawn("slow"), spawn("asker"), spawn("settled")], { stopReason: "toolUse" });
      }
      if (last.includes("CHILD-slow")) await held;
      if (last.includes("CHILD-asker")) return fauxAssistantMessage(askCall({ question: "Which colour?" }), { stopReason: "toolUse" });
      return fauxAssistantMessage("ok");
    };
    await boot({ root, script: script(seen, reply) });
    await say("SPAWN-NOW");
    const children = async () => await tw!.client.listChildren(tw!.home, { all: true });
    await until(async () => {
      expect((await tw!.client.getThread(tw!.home)).pendingCards).toHaveLength(1);
      expect((await children()).filter((c) => (c as { state?: string }).state === "done")).not.toHaveLength(0);
      expect((await tw!.client.getThread(tw!.home)).busy).toBe(false);
    });
    await new Promise((r) => setTimeout(r, 300));

    await fresh();

    await until(async () => expect(dividers(await chat())).toHaveLength(1));
    const page = dividers(await chat())[0]!.compaction!.summary;
    for (const child of await children()) expect(page).toContain(`- ${child.title} (${child.id})`);
    expect(page).toMatch(/asker.*waiting on the question: Which colour\?/);
    expect((await children()).find((c) => c.title === "slow")).toMatchObject({ state: "running" });

    release!();
    await until(async () => expect((await children()).find((c) => c.title === "slow")).toMatchObject({ state: "done" }));
    await until(async () => expect((await tw!.client.getThread(tw!.home)).busy).toBe(false));
    await new Promise((r) => setTimeout(r, 500));
    await tw!.stop();
    await boot({ root, script: script() });
    await until(async () => expect((await tw!.client.getThread(tw!.home)).busy).toBe(false));
    await new Promise((r) => setTimeout(r, 500));
    await fresh("r2");
    await until(async () => expect(dividers(await chat())).toHaveLength(2));
    expect(dividers(await chat())[1]!.compaction!.summary).toContain("- settled (");
  }, 60_000);

  /** Runs `between` inside the clear's commit, after the checks: where the page is built. */
  const betweenCheckAndWrite = (between: () => void) => {
    const conv = tw!.wolf.conversation;
    const real = conv.freshStart.bind(conv);
    const spy = vi.spyOn(conv, "freshStart").mockImplementation((r) => real({ ...r, page: () => (between(), r.page()) }));
    return () => spy.mockRestore();
  };

  it("keeps a card wolfd raises itself after the check, and marks the thread as needing the owner", async () => {
    const submit = vi.spyOn(ThreadRuntime.prototype, "submit");
    await boot();
    await say("hello");
    const home = submit.mock.contexts[0] as ThreadRuntime;
    submit.mockRestore();
    const card = { tool: "ask", title: "Late", fields: [{ id: "confirm", kind: "confirm" as const, label: "Go on?" }] };
    const restore = betweenCheckAndWrite(() => home.raiseClassifierCard("late-1", card));
    await expect(fresh()).resolves.toEqual({ accepted: true });
    restore();
    const thread = await tw!.client.getThread(tw!.home);
    expect(thread).toMatchObject({ status: "needs-you", pendingCards: [{ callId: "late-1" }] });
    expect(dividers(thread.messages)).toHaveLength(1);
  }, 30_000);

  it("logs one line when no model provider has a session to remove, and none for other session drops", async () => {
    const lines: string[] = [];
    await boot({ log: (line) => lines.push(line) });
    await say("hello");
    const missing = () => lines.filter((l) => l.includes("no model provider has a session to remove"));
    expect(missing()).toEqual([]);
    await fresh();
    expect(missing()).toEqual(["fresh start: no model provider has a session to remove"]);
  }, 30_000);

  it("gives the model the question with the answer to a card asked again after the clear", async () => {
    const seen: string[] = [];
    const reply: FauxResponseStep = (context) =>
      JSON.stringify(context.messages.at(-1)).includes("ASK-NOW")
        ? fauxAssistantMessage(askCall({ question: "Which colour?" }), { stopReason: "toolUse" })
        : fauxAssistantMessage("ok");
    const submit = vi.spyOn(ThreadRuntime.prototype, "submit");
    await boot({ script: script(seen, reply) });
    await say("ASK-NOW");
    const home = submit.mock.contexts[0] as ThreadRuntime;
    submit.mockRestore();
    const asked = (await tw!.client.getThread(tw!.home)).pendingCards![0]!;
    const answer = (value: string) => answerPaged(tw!.client, tw!.home, asked.callId, { answer: { value } });
    await answer("BLUE");
    await until(async () => expect((await tw!.client.getThread(tw!.home)).busy).toBe(false));
    await fresh();
    home.cards.reraise([{ callId: asked.callId, card: asked.card, answers: {} }]);
    await answer("GREEN");
    await until(async () => expect(seen.at(-1)).toContain("GREEN"));
    expect(seen.at(-1)).toContain("Which colour?");
    expect(seen.at(-1)).not.toContain("ASK-NOW");
  }, 30_000);

  it("reopens a card whose answer never arrived after a clear and a restart, and its answer reaches the model with the question", async () => {
    const root = restartable();
    const seen: string[] = [];
    const reply: FauxResponseStep = (context) =>
      JSON.stringify(context.messages.at(-1)).includes("ASK-NOW")
        ? fauxAssistantMessage(askCall({ question: "Which colour?" }), { stopReason: "toolUse" })
        : fauxAssistantMessage("ok");
    await boot({ root, script: script(seen, reply) });
    await say("ASK-NOW");
    const asked = (await tw!.client.getThread(tw!.home)).pendingCards![0]!;
    const answer = (value: string) => answerPaged(tw!.client, tw!.home, asked.callId, { answer: { value } });
    const lost = vi
      .spyOn(ThreadRuntime.prototype as never as { submitTurn: () => Promise<unknown> }, "submitTurn")
      .mockResolvedValue({ disposition: "queued", messageId: "lost" });
    await answer("BLUE");
    lost.mockRestore();
    await fresh();
    await tw!.stop();
    await boot({ root, script: script(seen, reply) });
    expect((await tw!.client.getThread(tw!.home)).pendingCards).toMatchObject([{ callId: asked.callId }]);
    await answer("GREEN");
    await until(async () => expect(seen.at(-1)).toContain("GREEN"));
    expect(seen.at(-1)).toContain("Which colour?");
  }, 30_000);

  it("runs a turn that asks, submitted between the check and the write, after the clear", async () => {
    const reply: FauxResponseStep = (context) =>
      JSON.stringify(context.messages.at(-1)).includes("ASK-NOW")
        ? fauxAssistantMessage(askCall({ question: "Which?" }), { stopReason: "toolUse" })
        : fauxAssistantMessage("ok");
    await boot({ script: script([], reply) });
    await say("hello");
    let sent: Promise<unknown> | undefined;
    const restore = betweenCheckAndWrite(() => void (sent = tw!.wolf.conversation.submit({ input: "ASK-NOW", whenBusy: "reject" })));
    await fresh();
    restore();
    await sent;
    await until(async () => expect((await tw!.client.getThread(tw!.home)).pendingCards).toHaveLength(1));
    const messages = await chat();
    expect(messages.findIndex((m) => m.compaction)).toBeLessThan(messages.findIndex((m) => m.text === "ASK-NOW"));
  }, 30_000);

  it("refuses while a question is written that the thread has not read yet", async () => {
    let asked = false;
    const reply: FauxResponseStep = (context) => {
      if (!JSON.stringify(context.messages.at(-1)).includes("ASK-NOW")) return fauxAssistantMessage("ok");
      asked = true;
      return fauxAssistantMessage(askCall({ question: "Which?" }), { stopReason: "toolUse" });
    };
    await boot({ script: script([], reply) });
    await say("hello");
    const behind = vi.spyOn(ThreadRuntime.prototype as never as { applyBatchInner(): void }, "applyBatchInner").mockImplementation(() => {});
    await tw!.wolf.conversation.submit({ input: "ASK-NOW", whenBusy: "reject" });
    await until(async () => expect(asked).toBe(true));
    await new Promise((r) => setTimeout(r, 500));
    await expect(fresh()).rejects.toMatchObject({ code: "busy", message: expect.stringContaining("open question") });
    behind.mockRestore();
  }, 30_000);
});

describe("fresh start: the page request and the notes", () => {
  const askPage = (pressId: string, id = tw!.home) => tw!.client.v1.threads.freshStartPage({ path: { id }, body: { pressId } });
  const idle = () => until(async () => expect((await tw!.client.getThread(tw!.home)).busy).toBe(false));
  const requests = async () => (await chat()).filter((m) => m.role === "user" && m.text.includes("[fresh-start id="));

  function pageWriter(): FauxResponseStep {
    return (context) => {
      const message = context.messages.at(-1)!;
      const text = JSON.stringify(message);
      const path = /write it to (\S+) with your write tool/.exec(text)?.[1];
      if (message.role !== "user" || !path) return fauxAssistantMessage("ok");
      return fauxAssistantMessage(fauxToolCall("write", { path, content: "## 2027-01-02\n\nTHE-NOTE" }), { stopReason: "toolUse" });
    };
  }

  const notesFiles = () => {
    const dir = join(tw!.wolf.config.den, "notes", tw!.home, "..");
    const main = join(tw!.wolf.config.den, "notes", `${tw!.home}.md`);
    return { dir, main, read: () => readFileSync(main, "utf8") };
  };

  it("asks once per press, and refuses a feature thread, a running turn and an open question, which stays open", async () => {
    const held = gate();
    const seen: string[] = [];
    const reply: FauxResponseStep = async (context) => {
      const last = JSON.stringify(context.messages.at(-1));
      if (last.includes("long")) await held;
      if (last.includes("ASK-NOW")) return fauxAssistantMessage(askCall({ question: "Which?" }), { stopReason: "toolUse" });
      return fauxAssistantMessage("ok");
    };
    await boot({ script: script(seen, reply) });
    const feature = await tw!.client.createThread("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    await expect(askPage("p1", feature.id)).rejects.toMatchObject({ code: "invalid_request" });

    await askPage("p1");
    await idle();
    await askPage("p1");
    expect(await requests()).toHaveLength(1);
    expect((await requests())[0]!.text).toContain(`${tw!.home}.p1.new.md`);
    expect((await requests())[0]!.text.endsWith("[fresh-start id=p1]")).toBe(true);

    await tw!.client.submit(tw!.home, "long", { whenBusy: "reject" });
    await expect(askPage("p2")).rejects.toMatchObject({ code: "busy", message: expect.stringContaining("still working") });
    release!();
    await idle();

    await say("ASK-NOW");
    await expect(askPage("p3")).rejects.toMatchObject({ code: "busy", message: expect.stringContaining("Answer or skip the open question first.") });
    expect((await tw!.client.getThread(tw!.home)).pendingCards).toHaveLength(1);
    expect(await requests()).toHaveLength(1);
  }, 30_000);

  it("stays refused when the owner types past an open question, also after a restart, until it is withdrawn or skipped", async () => {
    const root = restartable();
    const reply: FauxResponseStep = (context) => {
      const last = JSON.stringify(context.messages.at(-1));
      if (last.includes("ASK-NOW")) return fauxAssistantMessage(askCall({ question: "Which?" }), { stopReason: "toolUse" });
      const callId = /WITHDRAW (\S+) NOW/.exec(last)?.[1];
      return callId ? fauxAssistantMessage(fauxToolCall("ask_withdraw", { callId }), { stopReason: "toolUse" }) : fauxAssistantMessage("ok");
    };
    const refusal = { code: "busy", message: expect.stringContaining("Answer or skip the open question first.") };
    const pending = async () => (await tw!.client.getThread(tw!.home)).pendingCards ?? [];
    const closing = {
      withdrawn: async (callId: string) => say(`WITHDRAW ${callId} NOW`),
      skipped: async (callId: string) => void (await tw!.client.cards.skip(tw!.home, callId)),
    };
    await boot({ root, script: script([], reply) });
    for (const [name, close] of Object.entries(closing)) {
      await say("ASK-NOW");
      await say("something else");
      await tw!.stop();
      await boot({ root, script: script([], reply) });
      await expect(askPage(name)).rejects.toMatchObject(refusal);
      await expect(fresh(`fresh-${name}`)).rejects.toMatchObject(refusal);
      const [card] = await pending();
      await close(card!.callId);
      await until(async () => expect(await pending()).toEqual([]));
      await idle();
      await askPage(name);
      await idle();
      await fresh(`fresh-${name}`);
    }
    await until(async () => expect(dividers(await chat())).toHaveLength(2));
  }, 60_000);

  it("adds the wolf's notes once, on a clear that happens, and names the file on the page", async () => {
    await boot({ script: script([], pageWriter()) });
    await askPage("p1");
    await idle();
    const { main, read } = notesFiles();
    const conv = tw!.wolf.conversation;
    const lost = vi.spyOn(tw!.wolf.engine.conversations, "providerSessionId").mockRejectedValueOnce(new Error("storage unreadable"));
    await expect(fresh("fresh-p1")).rejects.toMatchObject({ message: expect.stringContaining("couldn't be removed") });
    lost.mockRestore();
    expect(() => read()).toThrow(/ENOENT/);

    const real = conv.freshStart.bind(conv);
    const fails = vi.spyOn(conv, "freshStart").mockImplementationOnce((r) =>
      real({
        ...r,
        page: () => {
          r.page();
          throw new Error("disk gone");
        },
      }),
    );
    await expect(fresh("fresh-p1")).rejects.toMatchObject({ message: "disk gone" });
    fails.mockRestore();
    await fresh("fresh-p1");
    await fresh("fresh-p1");

    expect(read()).toBe("<!-- fresh-start p1 -->\n## 2027-01-02\n\nTHE-NOTE\n\n");
    await until(async () => expect(dividers(await chat())).toHaveLength(1));
    expect(dividers(await chat())[0]!.compaction!.summary).toBe(`THE-PAGE\n\nNotes on finished subjects: ${main}`);
    expect(() => readFileSync(`${main.slice(0, -3)}.p1.new.md`)).toThrow(/ENOENT/);
  }, 30_000);

  it("clears nothing when the notes cannot be saved", async () => {
    await boot({ script: script([], pageWriter()) });
    await askPage("p1");
    await idle();
    const { main, read } = notesFiles();
    writeFileSync(main, "OLD-NOTES");
    chmodSync(main, 0o000);
    await expect(fresh("fresh-p1")).rejects.toMatchObject({
      code: "engine_error",
      message: expect.stringContaining("The notes on finished subjects couldn't be saved, so nothing was cleared. Try again."),
    });
    expect(dividers(await chat())).toHaveLength(0);
    chmodSync(main, 0o600);
    expect(read()).toBe("OLD-NOTES");
  }, 30_000);

  it("keeps the written page's notes on a refused press, and drops other presses' side files only at an accepted one", async () => {
    await boot({ script: script([], pageWriter()) });
    const { main, read } = notesFiles();
    const side = (pressId: string) => `${main.slice(0, -3)}.${pressId}.new.md`;
    await askPage("p1");
    await idle();
    const refused = vi.spyOn(ThreadRuntime.prototype, "submit").mockRejectedValueOnce(new HttpError("busy", "raced"));
    await expect(askPage("p2")).rejects.toMatchObject({ code: "busy" });
    refused.mockRestore();
    await fresh("fresh-p1");
    expect(read()).toContain("THE-NOTE");

    writeFileSync(side("cancelled"), "x");
    await askPage("p3");
    await idle();
    expect([side("cancelled"), side("p1"), side("p3")].map((p) => existsSync(p))).toEqual([false, false, true]);

    writeFileSync(side("newer"), "x");
    await fresh("fresh-p3");
    expect([side("p3"), side("newer")].map((p) => existsSync(p))).toEqual([false, true]);
  }, 30_000);

  it("refuses the page request while the context is being compacted", async () => {
    const held = gate();
    let summary = false;
    const reply: FauxResponseStep = async () => {
      if (summary) await held;
      return fauxAssistantMessage("ok");
    };
    await boot({ script: script([], reply), yaml: "compaction:\n  keepRecentTokens: 1\n" });
    await say("hello");
    await say("again");
    summary = true;
    await tw!.client.v1.threads.compact({ path: { id: tw!.home }, body: {} });
    await expect(askPage("p1")).rejects.toMatchObject({ code: "busy", message: expect.stringContaining("being compacted") });
    expect(await requests()).toHaveLength(0);
  }, 30_000);
});

/** A stand-in from a description, not the real plug-in: it resumes a session when message count and last tool call ids match. */
function resumingProvider() {
  const sessions = new Map<string, { role: string }[]>();
  const given: string[] = [];
  const toolIds = (messages: object[]) => JSON.stringify(messages.flatMap((m) => (m as { toolCallId?: string }).toolCallId ?? []).slice(-3));
  const reply: FauxResponseStep = (context, options) => {
    const messages = context.messages.filter((m) => m.role !== ("system" as string));
    const id = options!.sessionId!;
    const held = sessions.get(id);
    const resumed = held && held.length === messages.length - 1 && toolIds(held) === toolIds(messages.slice(0, -1));
    const used = resumed ? [...held, messages.at(-1)!] : messages;
    sessions.set(id, used);
    given.push(JSON.stringify(used));
    return fauxAssistantMessage("ok");
  };
  return { sessions, given, script: script([], reply), forget: (id: string) => void sessions.delete(id) };
}

describe("fresh start and the provider's own session", () => {
  // After the clear the transcript is [page, new message]: one message before the new one, as the old session holds.
  it("drops the session, so a session that looks the same cannot bring the old text back", async () => {
    const provider = resumingProvider();
    await boot({ script: provider.script, modelRelease: provider.forget });
    await say("OLD-QUESTION");
    await fresh();
    await say("NEW-QUESTION");
    expect(provider.given.at(-1)).toContain("THE-PAGE");
    expect(provider.given.at(-1)).not.toContain("OLD-");
  }, 30_000);

  it("clears nothing when the session cannot be removed", async () => {
    await boot({
      modelRelease: async () => {
        throw new Error("file in use");
      },
    });
    await say("hello");
    await expect(fresh()).rejects.toMatchObject({ message: expect.stringContaining("The old conversation couldn't be removed. Try again.") });
    expect(dividers(await chat())).toHaveLength(0);
  }, 30_000);

  it("clears nothing when the session cannot be looked up", async () => {
    await boot();
    await say("hello");
    vi.spyOn(tw!.wolf.engine.conversations, "providerSessionId").mockRejectedValueOnce(new Error("storage unreadable"));
    await expect(fresh()).rejects.toMatchObject({ message: expect.stringContaining("The old conversation couldn't be removed. Try again.") });
    expect(dividers(await chat())).toHaveLength(0);
  }, 30_000);

  it("clears nothing when a whole turn ran between dropping the session and the write", async () => {
    let ran = false;
    await boot({
      modelRelease: async () => {
        if (ran) return;
        ran = true;
        await say("meanwhile");
      },
    });
    await say("hello");
    await expect(fresh()).rejects.toMatchObject({ code: "busy", message: expect.stringContaining("moved on") });
    expect(dividers(await chat())).toHaveLength(0);
  }, 30_000);

  it("leaves no old session behind when wolfd stops between the write and the answer", async () => {
    const root = restartable();
    const provider = resumingProvider();
    await boot({ root, script: provider.script, modelRelease: provider.forget });
    await say("OLD-QUESTION");
    const conv = tw!.wolf.conversation;
    const real = conv.freshStart.bind(conv);
    const lost = vi.spyOn(conv, "freshStart").mockImplementation(async (r) => {
      await real(r);
      throw new Error("stopped before the answer");
    });
    await expect(fresh()).rejects.toMatchObject({ message: "stopped before the answer" });
    lost.mockRestore();
    await tw!.stop();
    await boot({ root, script: provider.script, modelRelease: provider.forget });
    await say("NEW-QUESTION");
    expect(provider.given.at(-1)).toContain("THE-PAGE");
    expect(provider.given.at(-1)).not.toContain("OLD-");
  }, 30_000);
});
