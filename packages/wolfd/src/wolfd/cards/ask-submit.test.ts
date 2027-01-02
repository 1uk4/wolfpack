/** The questionnaire's save / note / submit rules on a thread, against a fake conversation (no model): error codes and what is announced. */
import { createFocusStore } from "../adapters/focus-store.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stepsKey, type Card, type PendingCard, type ThreadEvent } from "@wolfpack/protocol";
import { CARD_DETAILS_KEY, confirmCard, pagedCard } from "@wolfpack/engine/turn";
import { askCard, withdrawResult } from "../../extensions/ask.js";
import { messagesFromEntries } from "../threads/messages.js";
import { olderCardEntries } from "./cards.js";
import { ThreadRuntime } from "../threads/thread.js";
import { storeAttachment } from "../threads/attachments.js";
import { loadHeld } from "../threads/queue/held-store.js";
import { removeThread, saveThread } from "../threads/threads.js";

/** A running turn that accepts steers; `gate` holds a submit in flight. */
function fakeEngine(entries: unknown[], idle = false) {
  const queue: unknown[][] = [];
  let wake: (() => void) | undefined;
  let nextId = 1;
  const submitted: Array<{ input: unknown; whenBusy: string; cardAnswers?: unknown }> = [];
  const queued: number[] = [];
  const state = { gate: undefined as Promise<void> | undefined, stopped: false, failSubmits: 0 };
  const push = (b: unknown[]) => {
    queue.push(b);
    wake?.();
  };
  const conv = {
    id: "1",
    async submit({ input, whenBusy, cardAnswers }: { input: unknown; whenBusy: string; cardAnswers?: unknown }) {
      if (state.failSubmits > 0) {
        state.failSubmits--;
        throw new Error("engine down");
      }
      submitted.push({ input, whenBusy, cardAnswers });
      const id = nextId++;
      queued.push(id);
      push([{ type: "submission", record: { type: "input", status: "queued", id } }]);
      if (state.gate) await state.gate;
      return { messageId: String(id), disposition: "steered" };
    },
    async abort() {
      push([
        { type: "turn_end" },
        { type: "run_end", inputs: [1] },
        ...queued.splice(0).map((id) => ({ type: "submission", record: { type: "input", status: "unanswered", reason: "aborted", id } })),
      ]);
    },
    async watch() {
      return {
        snapshot: {
          type: "snapshot",
          ...(idle ? {} : { run: { inputs: [1] } }),
          entries,
          tools: [],
          nestedTools: [],
          compactions: [],
          inbox: [],
          agent: {},
          usage: { models: {}, tools: {} },
        },
        batches: (async function* () {
          while (true) {
            const n = queue.shift();
            if (n) yield n;
            else if (state.stopped) return;
            else await new Promise<void>((r) => (wake = r));
          }
        })(),
        stop: async () => {
          state.stopped = true;
          wake?.();
        },
      };
    },
  };
  return { conv, submitted, state, push };
}

const q = (id: string, extra: object = {}) => ({ id, ask: id.toUpperCase(), kind: "free" as const, ...extra });
const card: Card = askCard({
  pages: [
    { title: "P1", questions: [q("a", { required: true }), q("b")] },
    { title: "P2", questions: [q("c", { required: true })] },
  ],
});
const unmarked: Card = { ...card, meta: undefined };
const toolEntry = (callId: string, c: Card) =>
  ({
    id: 10,
    kind: "pi.tool_result",
    model: [{ role: "toolResult", toolCallId: callId, toolName: "ask", content: [], timestamp: 1, details: { [CARD_DETAILS_KEY]: c } }],
  }) as never;

async function rig(c: Card = card, den?: string, entries: unknown[] = [toolEntry("k", c)], failSubmits = 0) {
  const eng = fakeEngine(entries);
  eng.state.failSubmits = failSubmits;
  const events: ThreadEvent[] = [];
  const host = {
    name: "w",
    focus: createFocusStore(undefined),
    settleMs: 200,
    closing: () => false,
    emitWolf() {},
    onError() {},
    stallTimeoutMs: 0,
    den,
  } as never;
  const rt = new ThreadRuntime({ id: "w/home" } as never, eng.conv as never, host);
  rt.observe((e) => events.push(e));
  await rt.attach();
  return { eng, rt, events };
}
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const code = (p: Promise<unknown> | (() => unknown)) =>
  Promise.resolve()
    .then(typeof p === "function" ? p : () => p)
    .then(
      () => "ok",
      (e: { code?: string }) => e.code,
    );
/** What was submitted since `from`, each without the superseded-question note the engine input may carry in front. */
const sent = (eng: { submitted: Array<{ input: unknown }> }, from: number) => eng.submitted.slice(from).map((x) => String(x.input).split("\n\n").pop());
const lastPending = (events: ThreadEvent[]) => [...events].reverse().find((e) => e.type === "card-pending") as { card: PendingCard } | undefined;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("questionnaire save, note and submit", () => {
  it("a submit naming another tool than the one that raised the card is a 400 and the card stays pending", async () => {
    const { eng, rt } = await rig();
    const before = eng.submitted.length;
    rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    await expect(rt.submitCard("k", { answers: { c: { value: "y" } }, tool: "crawl_run" })).rejects.toMatchObject({ code: "invalid_request" });
    expect(eng.submitted.length).toBe(before);
    expect(rt.detail().pendingCards).toHaveLength(1);
    expect((await rt.submitCard("k", { answers: { c: { value: "y" } }, tool: "ask" })).disposition).toBe("steered");
  });

  it("a submit missing required answers is one 400 naming every missing question by number and label", async () => {
    const { rt } = await rig();
    await expect(rt.submitCard("k", {})).rejects.toMatchObject({ code: "invalid_request", message: expect.stringMatching(/Q1 "A", Q3 "C"/) });
  });

  it("after a save, card-pending carries pageIndex, reached, the saved answers and the note", async () => {
    const { rt, events } = await rig();
    rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    rt.putCardNote("k", { text: "careful" });
    expect(lastPending(events)!.card).toMatchObject({ callId: "k", pageIndex: 1, reached: 1, pageAnswers: { a: { value: "x" } }, note: { text: "careful" } });
  });

  it("refuses a page or goto out of range and a stepsKey of other pages", async () => {
    const { rt } = await rig();
    expect(await code(() => rt.saveCardPage("k", 2, { answers: {} }))).toBe("invalid_request");
    expect(await code(() => rt.saveCardPage("k", 0, { answers: {}, goto: 5 }))).toBe("invalid_request");
    expect(await code(() => rt.saveCardPage("k", 0, { answers: {}, stepsKey: "a|b" }))).toBe("conflict");
    expect(await code(() => rt.saveCardPage("k", 0, { answers: {}, stepsKey: stepsKey(card) }))).toBe("ok");
  });

  it("binding text is a 409 for a stepsKey of other pages and accepted for the current one", async () => {
    const { rt } = await rig();
    expect(await code(() => rt.bindCardText("k", "a", "typed", [], undefined, "a|b"))).toBe("conflict");
    expect(await code(() => rt.bindCardText("k", "a", "typed", [], undefined, stepsKey(card)))).toBe("ok");
  });

  it("is 404 for an unknown card and after a plain message superseded the set", async () => {
    const { rt } = await rig(unmarked);
    expect(await code(rt.submitCard("nope", {}))).toBe("not_found");
    await rt.submit("never mind", "steer", [], { origin: "owner" });
    expect(await code(rt.submitCard("k", { answers: { a: { value: "x" }, c: { value: "y" } } }))).toBe("not_found");
    expect(await code(() => rt.putCardNote("k", { text: "n" }))).toBe("not_found");
    expect(await code(() => rt.saveCardPage("k", 0, { answers: {} }))).toBe("not_found");
  });

  it("an agent or system message waits behind an open questionnaire and is delivered, in order, after it is answered", async () => {
    const { eng, rt, events } = await rig();
    const before = eng.submitted.length;
    const a = await rt.submit("Report from work-x: first", "steer", [], { origin: "agent" });
    await rt.submit("task notice second", "steer", [], { origin: "system" });
    expect(a.disposition).toBe("held");
    expect(eng.submitted.length).toBe(before);
    expect(rt.detail().pendingCards).toHaveLength(1);
    expect(events.some((e) => e.type === "card-settled")).toBe(false);
    rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    await rt.submitCard("k", { answers: { c: { value: "y" } }, tool: "ask" });
    await tick(10);
    expect(eng.submitted.slice(before + 1).map((x) => String(x.input))).toEqual(["Report from work-x: first", "task notice second"]);
  });

  it("an owner message while others are held goes in first, then the held ones in order", async () => {
    const { eng, rt } = await rig();
    const before = eng.submitted.length;
    await rt.submit("held one", "steer", [], { origin: "agent" });
    await rt.submit("held two", "steer", [], { origin: "system" });
    await rt.submit("owner says", "steer", [], { origin: "owner" });
    await tick(10);
    expect(sent(eng, before)).toEqual(["owner says", "held one", "held two"]);
  });

  it("a held message delivered into a new card keeps the rest held, in order, until that card settles", async () => {
    const { eng, rt } = await rig();
    const before = eng.submitted.length;
    await rt.submit("one", "steer", [], { origin: "agent" });
    await rt.submit("two", "steer", [], { origin: "agent" });
    const real = eng.conv.submit;
    eng.conv.submit = async (r: never) => {
      const ack = await real(r);
      if (String((r as { input: unknown }).input) === "one")
        eng.push([
          {
            type: "snapshot",
            run: { inputs: [1] },
            entries: [toolEntry("k2", card)],
            tools: [],
            nestedTools: [],
            compactions: [],
            inbox: [],
            agent: {},
            usage: { models: {}, tools: {} },
          },
        ]);
      if (String((r as { input: unknown }).input) === "one") await new Promise((res) => setTimeout(res, 5)); // the pump sees the card before the ack returns
      return ack;
    };
    await rt.submit("never mind", "steer", [], { origin: "owner" });
    await tick(10);
    expect(sent(eng, before)).toEqual(["never mind", "one"]);
    expect(rt.detail().pendingCards?.map((c) => c.callId)).toEqual(["k2"]);
    await rt.submit("never mind 2", "steer", [], { origin: "owner" });
    await tick(10);
    expect(sent(eng, before)).toEqual(["never mind", "one", "never mind 2", "two"]);
  });

  it("rejects, rather than holds, a non-owner message sent with whenBusy reject while a card is open", async () => {
    const { rt } = await rig();
    expect(await code(rt.submit("x", "reject", [], { origin: "agent" }))).toBe("busy");
  });

  it("held messages survive a restart: a new runtime on the same den delivers them once no card is pending", async () => {
    const den = mkdtempSync(join(tmpdir(), "held-"));
    const first = await rig(card, den);
    await first.rt.submit("kept across restart", "steer", [], { origin: "agent" });
    await first.rt.close();
    const second = await rig(card, den, []);
    await tick(10);
    expect(second.eng.submitted.map((x) => String(x.input))).toEqual(["kept across restart"]);
    const third = await rig(card, den, []);
    await tick(10);
    expect(third.eng.submitted).toEqual([]); // delivered once, then cleared from disk
  });

  it("two identical held notices are both delivered (no text dedupe)", async () => {
    const { eng, rt } = await rig();
    const before = eng.submitted.length;
    await rt.submit("same notice", "steer", [], { origin: "system" });
    await rt.submit("same notice", "steer", [], { origin: "system" });
    rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    await rt.submitCard("k", { answers: { c: { value: "y" } }, tool: "ask" });
    await tick(10);
    expect(sent(eng, before + 1)).toEqual(["same notice", "same notice"]);
  });

  it("a failed delivery keeps the entry on disk and retries it later; it is removed only once accepted", async () => {
    const den = mkdtempSync(join(tmpdir(), "held-"));
    const first = await rig(card, den);
    await first.rt.submit("must not be lost", "steer", [], { origin: "agent" });
    await first.rt.close();
    const second = await rig(card, den, [], 1);
    await tick(10);
    expect(second.eng.submitted).toEqual([]);
    expect(loadHeld(den, "w/home").map((h) => h.text)).toEqual(["must not be lost"]); // crash window: still on disk
    await tick(2100);
    expect(second.eng.submitted.map((x) => String(x.input))).toEqual(["must not be lost"]);
    expect(loadHeld(den, "w/home")).toEqual([]);
  });

  it("a retried child delivery (same [delivery id] marker) is not sent twice while its held copy waits or is in flight", async () => {
    const { eng, rt } = await rig();
    const before = eng.submitted.length;
    const text = "result\n\n[delivery d1]";
    const a = await rt.submit(text, "steer", [], { origin: "agent", internal: true });
    expect((await rt.submit(text, "steer", [], { origin: "agent", internal: true })).messageId).toBe(a.messageId);
    rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    await rt.submitCard("k", { answers: { c: { value: "y" } }, tool: "ask" });
    let release!: () => void;
    eng.state.gate = new Promise<void>((r) => (release = r));
    await tick(10); // the drain's delivery is now in flight (held copy still queued)
    await rt.submit(text, "steer", [], { origin: "agent", internal: true });
    eng.state.gate = undefined;
    release();
    await tick(10);
    expect(eng.submitted.filter((x) => String(x.input).includes("[delivery d1]"))).toHaveLength(1);
  });

  it("removing a thread deletes its held file", async () => {
    const den = mkdtempSync(join(tmpdir(), "held-"));
    const { rt } = await rig(card, den);
    await rt.submit("orphan", "steer", [], { origin: "agent" });
    expect(loadHeld(den, "w/home")).toHaveLength(1);
    saveThread(den, { id: "w/home", conversationId: "1", kind: "feature", title: "t" } as never);
    removeThread(den, "w/home");
    expect(loadHeld(den, "w/home")).toEqual([]);
  });

  it("a parent agent's message into a child does not supersede the child's open question; the operator's does", async () => {
    const eng = fakeEngine([toolEntry("k", unmarked)]);
    const host = {
      name: "w",
      focus: createFocusStore(undefined),
      settleMs: 200,
      closing: () => false,
      emitWolf() {},
      onError() {},
      stallTimeoutMs: 0,
      den: undefined,
      childOwner: {
        submit: async () => {
          throw new Error("must not route");
        },
        abort: async () => {},
      },
    } as never;
    const child = {
      id: "w/sub-1",
      wolf: "w",
      kind: "subagent",
      title: "a",
      parentThreadId: "w/home",
      agent: "tester",
      state: "running",
      startedAt: "2026-01-01T00:00:00.000Z",
      tokens: 0,
    };
    const rt = new ThreadRuntime(child as never, eng.conv as never, host);
    await rt.attach();
    const ack = await rt.submit("from the parent agent", "steer", [], { origin: "agent", viaManager: true });
    expect(ack.disposition).toBe("held");
    expect(rt.detail().pendingCards).toHaveLength(1);
    await rt.submit("operator", "steer", [], { origin: "owner", viaManager: true });
    expect(rt.detail().pendingCards).toBeUndefined();
  });

  it("an owner message supersedes a paged questionnaire and the settle event carries the pages already answered", async () => {
    const { rt, events } = await rig(unmarked);
    rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    await rt.submit("never mind", "steer", [], { origin: "owner" });
    expect(events.find((e) => e.type === "card-settled" && e.callId === "k")).toMatchObject({
      closed: "superseded",
      pageAnswers: { a: { value: "x" } },
      pagesDone: 1,
    });
  });

  it("a refetched transcript shows the pages a superseded paged card had answered", async () => {
    const callEntry = {
      id: 9,
      kind: "pi.assistant",
      model: [{ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "k", name: "ask", arguments: {} }] }],
    } as never;
    const { rt } = await rig(unmarked, undefined, [callEntry, toolEntry("k", unmarked)]);
    rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    await rt.submit("never mind", "steer", [], { origin: "owner" });
    const call = rt
      .detail()
      .messages.flatMap((m) => m.tools ?? [])
      .find((t) => t.callId === "k");
    expect(call).toMatchObject({ pageAnswers: { a: { value: "x" } }, pagesDone: 1 });
  });

  it("a superseded paged card still shows its answered pages after the thread is rebuilt from disk", async () => {
    const callEntry = {
      id: 9,
      kind: "pi.assistant",
      model: [{ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "k", name: "ask", arguments: {} }] }],
    } as never;
    const den = mkdtempSync(join(tmpdir(), "wolfd-sup-"));
    const first = await rig(unmarked, den, [callEntry, toolEntry("k", unmarked)]);
    first.rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    await first.rt.submit("never mind", "steer", [], { origin: "owner" });
    const second = await rig(unmarked, den, [callEntry, toolEntry("k", unmarked)]);
    const call = second.rt
      .detail()
      .messages.flatMap((m) => m.tools ?? [])
      .find((t) => t.callId === "k");
    expect(call).toMatchObject({ pageAnswers: { a: { value: "x" } }, pagesDone: 1 });
  });

  it("a message closing an old questionnaire carries its drafted images once, within the per-message cap, naming what was left out", async () => {
    const den = mkdtempSync(join(tmpdir(), "wolfd-img-"));
    const { eng, rt } = await rig(unmarked, den);
    const [o1, o2, o3, o4, o5, o6, o7, d1, d2] = Array.from(
      { length: 9 },
      (_, i) => storeAttachment(den, "w/home", Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(8, i + 1)]), "image/png").id,
    );
    rt.bindCardText("k", "a", "", [o1!, d1!]);
    rt.bindCardText("k", "b", "", [d2!]);
    const own = [o1!, o2!, o3!, o4!, o5!, o6!, o7!];
    await rt.submit(
      "never mind",
      "steer",
      own.map((id) => ({ id })),
      { origin: "owner" },
    );
    const parts = eng.submitted[0]!.input as unknown as { type: string; text?: string }[];
    expect(parts.filter((x) => x.type === "image")).toHaveLength(8);
    expect(parts.map((x) => x.text ?? "").join("\n")).toContain("1 more image was not sent");
  });

  it("a paged submit drops the answer of a showIf-hidden question: it is neither delivered nor shown to the agent", async () => {
    const opts = [
      { label: "Yes", value: "yes" },
      { label: "No", value: "no" },
    ];
    const gated: Card = {
      tool: "ask",
      paged: true,
      fields: [
        { id: "mode", kind: "single", label: "Mode?", options: opts, allowOther: false },
        { id: "why", kind: "free-text", label: "Why?", showIf: { field: "mode", equals: "yes" } },
      ],
      steps: [{ title: "P1", fields: ["mode", "why"] }],
    };
    const { rt, eng } = await rig(gated);
    await rt.submitCard("k", { answers: { mode: { value: "no" }, why: { value: "stale" } } });
    expect(eng.submitted).toHaveLength(1);
    expect(eng.submitted[0].cardAnswers).toMatchObject({ cards: [{ callId: "k", answers: { mode: { value: "no" } } }] });
    const delivered = JSON.stringify(eng.submitted[0]);
    expect(delivered).not.toContain("stale");
    expect(delivered).not.toContain("Why?");
  });

  it("a second submit while the first is in flight is a 409 and delivers once", async () => {
    const { rt, eng } = await rig();
    let release!: () => void;
    eng.state.gate = new Promise<void>((r) => (release = r));
    rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    const first = rt.submitCard("k", { answers: { c: { value: "y" } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(await code(rt.submitCard("k", { answers: { c: { value: "y" } } }))).toBe("conflict");
    expect(await code(() => rt.saveCardPage("k", 0, { answers: {} }))).toBe("conflict");
    expect(await code(() => rt.bindCardText("k", "a", "typed"))).toBe("conflict");
    release();
    await first;
    expect(eng.submitted).toHaveLength(1); // one delivery
    expect(eng.submitted[0].cardAnswers).toMatchObject({ cards: [{ callId: "k", answers: { a: { value: "x" }, c: { value: "y" } } }] });
  });

  it("an ask_revise rejected after the submit was claimed is still told to the agent", async () => {
    const { rt, eng } = await rig();
    let release!: () => void;
    eng.state.gate = new Promise<void>((r) => (release = r));
    rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    const sub = rt.submitCard("k", { answers: { c: { value: "y" } } });
    await tick(0);
    const rev = askCard({ pages: [{ title: "New", questions: [q("n1")] }] }, "k");
    eng.push([{ type: "message_end", entry: { ...(toolEntry("rev", rev) as object), id: 11 } }]);
    await tick(10);
    release();
    await sub;
    await tick(10);
    expect(JSON.stringify(eng.submitted.slice(1).map((s) => s.input))).toMatch(/ask_revise was NOT applied/);
  });

  it("a withdrawn submit that fails for good gives back the on-screen page's answers too", async () => {
    const { rt, eng } = await rig();
    rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    const sub = rt.submitCard("k", { answers: { c: { value: "y" } } }); // c was only on screen, never saved
    await tick(10);
    await sub;
    eng.state.failSubmits = 2;
    const ab = rt.abort();
    await tick(100);
    await ab;
    expect(rt.detail().pendingCards?.[0]).toMatchObject({ callId: "k", pageAnswers: { a: { value: "x" }, c: { value: "y" } } });
  });
});

describe("a questionnaire the owner writes past", () => {
  const note = '(Your ask questionnaire (call k) is still open; do not ask it again. Questions: "A; B; C")\n\n';
  const userEntry = (text: string, id = 11) => ({ id, kind: "pi.user", model: [{ role: "user", content: text, timestamp: 2 }] }) as never;
  const withdrawEntry = { ...(toolEntry("w", withdrawResult("k").card as Card) as object), id: 12 } as never;
  const pendingIds = (rt: ThreadRuntime) => (rt.detail().pendingCards ?? []).map((c) => c.callId);
  const owner = (rt: ThreadRuntime, text: string) => rt.submit(text, "steer", [], { origin: "owner" });

  it("stays open, says so at the head of each owner message, and can still be answered", async () => {
    const { eng, rt, events } = await rig();
    await owner(rt, "a question first");
    await owner(rt, "and another");
    expect(eng.submitted.map((x) => String(x.input))).toEqual([`${note}a question first`, `${note}and another`]);
    expect(events.filter((e) => e.type === "card-settled")).toEqual([]);
    expect(pendingIds(rt)).toEqual(["k"]);
    rt.saveCardPage("k", 0, { answers: { a: { value: "x" } } });
    await rt.submitCard("k", { answers: { c: { value: "y" } } });
    expect(String(eng.submitted[2]!.input)).toContain("Q1 A: x");
    expect(pendingIds(rt)).toEqual([]);
  });

  it("can still be skipped", async () => {
    const { eng, rt } = await rig();
    await owner(rt, "hm");
    await rt.skipCard("k");
    expect(eng.submitted[1]!.cardAnswers).toMatchObject({ cards: [{ callId: "k", skipped: true }] });
  });

  it("holds a sub-agent result until the owner writes past it, also after a restart", async () => {
    const { eng, rt } = await rig();
    expect((await rt.submit("result", "steer", [], { origin: "agent" })).disposition).toBe("held");
    await owner(rt, "hello");
    await tick(10);
    expect(sent(eng, 0)).toEqual(["hello", "result"]);
    const again = await rig(card, undefined, [toolEntry("k", card), userEntry(`${note}hello`)]);
    expect(pendingIds(again.rt)).toEqual(["k"]);
    expect((await again.rt.submit("later", "steer", [], { origin: "agent" })).disposition).toBe("steered");
  });

  it("is closed after a restart when it carries no mark, as before", async () => {
    const old = { ...card, meta: undefined };
    const { rt } = await rig(old, undefined, [toolEntry("k", old), userEntry("hello")]);
    expect(pendingIds(rt)).toEqual([]);
  });

  it("sends the answers of two open ones one by one, the newer first", async () => {
    const newer = askCard({ pages: [{ title: "N", questions: [q("n")] }] });
    const { eng, rt } = await rig(card, undefined, [toolEntry("k", card), { ...(toolEntry("n", newer) as object), id: 11 }]);
    await owner(rt, "later");
    await rt.skipCard("n");
    await rt.skipCard("k");
    expect(eng.submitted.slice(1).map((x) => (x.cardAnswers as { cards: { callId: string }[] }).cards.map((c) => c.callId))).toEqual([["n"], ["k"]]);
  });

  const confirm = { ...(toolEntry("c", confirmCard({ tool: "crawl_run", question: "Run it?" })) as object), id: 11 };
  const answeredIds = (input: { cardAnswers?: unknown }) => (input.cardAnswers as { cards: { callId: string }[] }).cards.map((x) => x.callId);

  it("does not hold another card's answer back", async () => {
    const newer = { ...(toolEntry("n", askCard({ pages: [{ title: "N", questions: [q("n")] }] })) as object), id: 12 };
    const { eng, rt } = await rig(card, undefined, [toolEntry("k", card), newer]);
    await rt.skipCard("n");
    eng.push([{ type: "message_end", entry: confirm }]);
    await tick(10);
    await rt.answerCard("c", { confirm: { value: true } });
    expect(eng.submitted.map(answeredIds)).toEqual([["n"], ["c"]]);
    expect(pendingIds(rt)).toEqual(["k"]);
  });

  it("sends a skip held for a sibling once the owner's message has replaced the sibling", async () => {
    const { eng, rt } = await rig(card, undefined, [toolEntry("k", card), confirm]);
    await rt.skipCard("k");
    expect(eng.submitted).toEqual([]);
    await owner(rt, "hello");
    await tick(10);
    expect(eng.submitted.slice(1).map(answeredIds)).toEqual([["k"]]);
    expect(pendingIds(rt)).toEqual([]);
  });

  it("sends that skip also when the message's entry is read before its submit returns", async () => {
    const { eng, rt } = await rig(card, undefined, [toolEntry("k", card), confirm]);
    await rt.skipCard("k");
    let open!: () => void;
    eng.state.gate = new Promise<void>((r) => (open = r));
    const sending = owner(rt, "hello");
    await tick(10);
    eng.push([{ type: "message_end", entry: userEntry(`${note}hello`, 12) }]);
    await tick(10);
    eng.state.gate = undefined;
    open();
    await sending;
    await tick(10);
    expect(eng.submitted.slice(1).map(answeredIds)).toEqual([["k"]]);
  });

  it("reads answered when the answers were sent while it was being withdrawn", () => {
    const asked = {
      id: 9,
      kind: "pi.assistant",
      model: [{ role: "assistant", content: ["k", "w"].map((id) => ({ type: "toolCall", id, name: "ask", arguments: {} })), timestamp: 1 }],
    };
    const answer = { id: 13, kind: "wolfpack.card-answer", data: { cards: [{ callId: "k", answers: { a: { value: "x" } } }] } };
    const done = messagesFromEntries([asked, toolEntry("k", card), withdrawEntry, answer] as never);
    const call = done[0]!.tools![0]!;
    expect([call.closed, call.withdrawn, call.dismissed]).toEqual(["answered", undefined, undefined]);
  });

  it("closes when withdrawn, live and after a restart; unknown and closed calls are refused", async () => {
    const { eng, rt, events } = await rig();
    expect(rt.cards.withdrawProblem("other")).toMatch(/no open questionnaire/);
    eng.push([{ type: "message_end", entry: withdrawEntry }]);
    await tick(10);
    expect(events.filter((e) => e.type === "card-settled")).toMatchObject([{ callId: "k", closed: "superseded", withdrawn: true }]);
    expect(pendingIds(rt)).toEqual([]);
    expect(rt.cards.withdrawProblem("k")).toMatch(/no open questionnaire/);
    const again = await rig(card, undefined, [toolEntry("k", card), withdrawEntry]);
    expect(pendingIds(again.rt)).toEqual([]);
  });

  it("reads in the history without the note, and as withdrawn once it is", () => {
    const call = { type: "toolCall", id: "k", name: "ask", arguments: {} };
    const asked = {
      id: 9,
      kind: "pi.assistant",
      model: [{ role: "assistant", content: [call, { ...call, id: "w", name: "ask_withdraw" }], timestamp: 1 }],
    } as never;
    const list = messagesFromEntries([asked, toolEntry("k", card), userEntry(`${note}hello`)]);
    expect(list[1]!.text).toBe("hello");
    expect(list[0]!.tools![0]!.closed).toBeUndefined();
    const done = messagesFromEntries([asked, toolEntry("k", card), withdrawEntry]);
    expect(done[0]!.tools![0]).toMatchObject({ closed: "superseded", dismissed: true, withdrawn: true });
  });

  it("keeps the messages that passed it when older entries are read back", () => {
    const keep = olderCardEntries();
    const entries = [toolEntry("k", card), userEntry("plain", 11), userEntry(`${note}hi`, 12), userEntry("other", 13)];
    expect(entries.map((e) => keep(e))).toEqual([true, true, true, false]);
  });
});

/** A parent thread and a subagent child sharing one host, as wolfd wires them (ancestorsOf / descendantsOf by parentThreadId). */
async function family(opts: { parentCard?: boolean; grandchild?: boolean } = {}) {
  const threads = new Map<string, ThreadRuntime>();
  const wolfEvents: Array<{ type: string; [k: string]: unknown }> = [];
  const rel = (id: string, up: boolean): ThreadRuntime[] => {
    if (up) {
      const out: ThreadRuntime[] = [];
      for (let p = threads.get(id)?.summary.parentThreadId; p && threads.get(p); p = threads.get(p)?.summary.parentThreadId)
        out.push(threads.get(p) as ThreadRuntime);
      return out;
    }
    const kids = [...threads.values()].filter((t) => t.summary.parentThreadId === id);
    return [...kids, ...kids.flatMap((k) => rel(k.summary.id, false))];
  };
  const host = {
    name: "w",
    focus: createFocusStore(undefined),
    settleMs: 200,
    closing: () => false,
    emitWolf: (e: never) => void wolfEvents.push(e),
    onError() {},
    stallTimeoutMs: 0,
    den: undefined,
    ancestorsOf: (id: string) => rel(id, true),
    descendantsOf: (id: string) => rel(id, false),
  } as never;
  const askEntry = (callId: string, ts: number) =>
    ({
      id: 10,
      kind: "pi.tool_result",
      model: [{ role: "toolResult", toolCallId: callId, toolName: "ask", content: [], timestamp: ts, details: { [CARD_DETAILS_KEY]: card } }],
    }) as never;
  const parentEng = fakeEngine(opts.parentCard ? [askEntry("pk", 3000)] : [], true);
  const parent = new ThreadRuntime({ id: "w/home", kind: "home", title: "home" } as never, parentEng.conv as never, host);
  threads.set("w/home", parent);
  const kidEng = fakeEngine([], true);
  const kid = new ThreadRuntime(
    { id: "w/kid", kind: "subagent", title: "ask-sheet", agent: "worker", parentThreadId: "w/home" } as never,
    kidEng.conv as never,
    host,
  );
  threads.set("w/kid", kid);
  const grandEng = fakeEngine([], true);
  const grand = new ThreadRuntime(
    { id: "w/grand", kind: "subagent", title: "deep", agent: "worker", parentThreadId: "w/kid" } as never,
    grandEng.conv as never,
    host,
  );
  if (opts.grandchild) threads.set("w/grand", grand);
  const parentEvents: ThreadEvent[] = [];
  parent.observe((e) => parentEvents.push(e));
  await parent.attach();
  await kid.attach();
  if (opts.grandchild) await grand.attach();
  /** The child raises an `ask` card live at timestamp `ts`. */
  const kidRaises = async (callId = "kk", ts = 2000) => {
    kidEng.push([{ type: "message_end", entry: askEntry(callId, ts) }]);
    await tick(10);
  };
  const grandRaises = async (callId = "gk", ts = 2500) => {
    grandEng.push([{ type: "message_end", entry: askEntry(callId, ts) }]);
    await tick(10);
  };
  return { parent, kid, grand, parentEng, kidEng, grandEng, parentEvents, wolfEvents, kidRaises, grandRaises };
}

describe("a subagent's questionnaire queues in the parent's sheet", () => {
  it("shows in the parent's pendingCards, stamped with its source and the child's threadId, oldest first", async () => {
    const f = await family({ parentCard: true });
    await f.kidRaises("kk", 2000); // raised before the parent's own card (timestamp 3000)
    expect(f.parent.detail().pendingCards?.map((c) => [c.callId, c.threadId, c.source])).toEqual([
      ["kk", "w/kid", { kind: "subagent", label: "worker: ask-sheet" }],
      ["pk", "w/home", { kind: "self", label: "you" }],
    ]);
  });

  it("is also announced on the parent stream and the wolf stream, and its settle too", async () => {
    const f = await family();
    await f.kidRaises();
    const raised = f.parentEvents.find((e) => e.type === "card-pending") as { card: PendingCard } | undefined;
    expect(raised?.card).toMatchObject({ callId: "kk", threadId: "w/kid", source: { kind: "subagent", label: "worker: ask-sheet" } });
    expect(f.wolfEvents.find((e) => e.type === "card-pending")).toMatchObject({ card: { callId: "kk", threadId: "w/kid" } });
    f.kid.saveCardPage("kk", 0, { answers: { a: { value: "x" } } });
    await f.kid.submitCard("kk", { answers: { c: { value: "y" } } });
    await tick(10);
    expect(f.parentEvents.find((e) => e.type === "card-settled")).toMatchObject({ callId: "kk", outcome: "answered" });
  });

  it("makes the parent needs-you while it is pending, and the child's own status stays idle", async () => {
    const f = await family();
    expect(f.parent.status()).toBe("idle");
    await f.kidRaises();
    expect(f.parent.status()).toBe("needs-you");
    expect(f.kid.status()).toBe("idle");
    expect(f.wolfEvents).toContainEqual({ type: "thread-status", threadId: "w/home", status: "needs-you" });
  });

  it("orders mixed Z and +00:00 raise times by the instant, not the text", async () => {
    const f = await family({ parentCard: true });
    await f.kidRaises("kk", 1000);
    // The parent's own card was raised at 3000 ms (…03.000Z); a +00:00 form of an earlier instant must still sort first.
    const kidCard = f.kid.cards.pending()[0] as PendingCard;
    f.kid.cards.pending = () => [{ ...kidCard, raisedAt: "1970-01-01T01:00:01+01:00" }]; // 1 s: text sorts after "…00:00:03.000Z", the instant before
    expect(f.parent.detail().pendingCards?.map((c) => c.callId)).toEqual(["kk", "pk"]);
    f.kid.cards.pending = () => [{ ...kidCard, raisedAt: "1969-12-31T23:00:05-01:00" }]; // 5 s: text sorts before, the instant after
    expect(f.parent.detail().pendingCards?.map((c) => c.callId)).toEqual(["pk", "kk"]);
  });

  it("a subagent with a card of its own child stays idle while its parent is needs-you", async () => {
    const f = await family({ grandchild: true });
    await f.grandRaises();
    expect(f.kid.status()).toBe("idle");
    expect(f.parent.status()).toBe("needs-you");
    expect(f.parent.detail().pendingCards?.map((c) => c.callId)).toEqual(["gk"]);
  });

  it("leaves the parent's needs-you once the child's card is answered", async () => {
    const f = await family();
    await f.kidRaises();
    expect(f.parent.status()).toBe("needs-you");
    f.kid.saveCardPage("kk", 0, { answers: { a: { value: "x" } } });
    await f.kid.submitCard("kk", { answers: { c: { value: "y" } } });
    await tick(10);
    expect(f.parent.detail().pendingCards).toBeUndefined();
    expect(f.parent.status()).not.toBe("needs-you");
  });

  it("stamps a tool confirmation with the tool's name as its source", async () => {
    const f = await family();
    f.kidEng.push([
      {
        type: "message_end",
        entry: {
          id: 11,
          kind: "pi.tool_result",
          model: [
            {
              role: "toolResult",
              toolCallId: "tc",
              toolName: "crawl_run",
              content: [],
              timestamp: 2000,
              details: { [CARD_DETAILS_KEY]: { ...card, tool: "crawl_run" } },
            },
          ],
        } as never,
      },
    ]);
    await tick(10);
    expect(f.parent.detail().pendingCards?.[0]).toMatchObject({ callId: "tc", source: { kind: "tool", label: "crawl_run" } });
  });

  it("is left pending by a plain message to the parent, and so is the parent's own questionnaire", async () => {
    const f = await family({ parentCard: true });
    await f.kidRaises();
    await f.parent.submit("never mind", "steer", [], { origin: "owner" });
    await tick(10);
    expect(f.parent.detail().pendingCards?.map((c) => c.callId)).toEqual(["kk", "pk"]);
    expect(f.parentEvents.filter((e) => e.type === "card-settled")).toEqual([]);
  });

  it("settles as superseded on the parent stream when the child is discarded", async () => {
    const f = await family();
    await f.kidRaises();
    f.kid.closeAsChild();
    expect(f.parentEvents.find((e) => e.type === "card-settled")).toMatchObject({ callId: "kk", outcome: "dismissed", closed: "superseded" });
    expect(f.parent.status()).toBe("idle");
  });
});

describe("one-page confirm cards raised through the questionnaire queue", () => {
  const confirm = pagedCard(confirmCard({ tool: "thread_open", question: "Hand off?" }));
  const confirmField = confirm.fields[0]!.id;

  it("a single-page confirm card is answered in one shot", async () => {
    const { eng, rt } = await rig(confirm);
    const before = eng.submitted.length;
    const ack = await rt.answerCard("k", { [confirmField]: { value: true } }, "thread_open");
    expect(ack.disposition).toBe("steered");
    expect(eng.submitted.length).toBe(before + 1);
    expect(rt.detail().pendingCards ?? []).toHaveLength(0);
  });

  it("a confirm card a chat message superseded is no longer pending, and dismissing it still succeeds", async () => {
    // A hand-off (thread_open) confirm survives a chat message, so another confirm tool stands for the superseded one.
    const { rt } = await rig(pagedCard(confirmCard({ tool: "task_done", question: "Ship it?" })));
    await rt.submit("never mind", "steer", [], { origin: "owner" });
    expect(rt.detail().pendingCards ?? []).toHaveLength(0);
    expect(await code(rt.skipCard("k"))).toBe("ok");
  });
});
