import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createFocusStore } from "./adapters/focus-store.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadEvent } from "@wolfpack/protocol";
import { ThreadRuntime } from "./threads/thread.js";
import { storeAttachment } from "./threads/attachments.js";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "./testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "./testing/test-wolf.js";

/** A fake engine whose queued steers are withdrawn on abort, like pi-durable's. */
function fakeEngine(snapshotExtra: Record<string, unknown> = {}) {
  const queue: unknown[][] = [];
  let wake: (() => void) | undefined;
  let nextId = 1;
  const queued: number[] = [];
  const submitted: Array<{ input: unknown; whenBusy: string }> = [];
  const state = {
    runId: null as number | null,
    failSubmits: 0,
    attempts: 0,
    gate: undefined as Promise<void> | undefined,
    abortGate: undefined as Promise<void> | undefined,
    stopped: false,
  };
  const push = (b: unknown[]) => {
    queue.push(b);
    wake?.();
  };
  const conv = {
    id: "1",
    async submit({ input, whenBusy }: { input: unknown; whenBusy: string }) {
      state.attempts++;
      if (state.failSubmits > 0) {
        state.failSubmits--;
        throw new Error("engine down");
      }
      submitted.push({ input, whenBusy });
      const id = nextId++;
      if (state.runId === null) {
        state.runId = id;
        push([
          {
            type: "submission",
            record: { type: "input", status: "placed", id },
          },
          { type: "run_start", inputs: [id] },
          { type: "turn_start" },
        ]);
        return { messageId: String(id), disposition: "started" };
      }
      queued.push(id);
      push([{ type: "submission", record: { type: "input", status: "queued", id } }]);
      if (state.gate) await state.gate;
      return {
        messageId: String(id),
        disposition: whenBusy === "steer" ? "steered" : "queued",
      };
    },
    async abort() {
      await state.abortGate;
      const id = state.runId;
      state.runId = null;
      const out: unknown[] = [
        { type: "turn_end" },
        { type: "run_end", inputs: [id] },
        {
          type: "submission",
          record: {
            type: "input",
            status: "unanswered",
            reason: "aborted",
            id,
          },
        },
      ];
      for (const q of queued.splice(0))
        out.push({
          type: "submission",
          record: {
            type: "input",
            status: "unanswered",
            reason: "aborted",
            id: q,
          },
        });
      push(out);
    },
    async watch() {
      if (snapshotExtra.run) state.runId = 1;
      return {
        snapshot: {
          type: "snapshot",
          entries: [],
          tools: [],
          nestedTools: [],
          compactions: [],
          inbox: [],
          agent: {},
          usage: { models: {}, tools: {} },
          ...snapshotExtra,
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
  return { conv, push, submitted, state };
}

async function rig(stallTimeoutMs?: number, snapshotExtra: Record<string, unknown> = {}, den?: string, kind?: "home", beforeTurn?: () => Promise<void>) {
  const eng = fakeEngine(snapshotExtra);
  const events: ThreadEvent[] = [];
  const errors: unknown[] = [];
  const wolfEvents: Array<{
    type: string;
    data?: {
      threadId: string;
      toolName: string;
      callId: string;
      seconds: number;
    };
  }> = [];
  const host = {
    name: "w",
    den,
    focus: createFocusStore(den),
    settleMs: 200,
    beforeTurn,
    closing: () => false,
    emitWolf: (e: { type: string }) => {
      wolfEvents.push(e as never);
    },
    onError: (e: unknown) => errors.push(e),
    ...(stallTimeoutMs !== undefined ? { stallTimeoutMs } : {}),
  } as never;
  const rt = new ThreadRuntime({ id: "w/home", kind } as never, eng.conv as never, host);
  rt.observe((e) => events.push(e));
  await rt.attach();
  return { eng, rt, events, errors, wolfEvents };
}
const stalled = (events: ThreadEvent[]) => events.filter((e) => e.type === "error" && /stalled/.test(e.message));
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const toolStart = (id: string) => ({
  type: "tool_execution_start",
  toolCallId: id,
  toolName: "bash",
  args: {},
});
const toolEnd = (id: string) => ({
  type: "tool_execution_end",
  toolCallId: id,
  toolName: "bash",
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("owner messages survive an abort", () => {
  it("re-submits queued steers (never placed) as one next message, in order", async () => {
    const { eng, rt } = await rig(0);
    await rt.submit("start", "steer", [], { origin: "owner" });
    await rt.submit("first", "steer", [], { origin: "owner" });
    await rt.submit("second", "steer", [], { origin: "owner" });
    await rt.abort();
    await tick(10);
    expect(eng.submitted.length).toBe(4);
    expect(eng.submitted[3].input).toBe("first\n\nsecond");
  });

  it("does not re-deliver a steer placed before the abort, nor internal submits", async () => {
    const { eng, rt } = await rig(0);
    await rt.submit("start", "steer", [], { origin: "owner" });
    await rt.submit("placed one", "steer", [], { origin: "owner" });
    await rt.submit("held result", "steer", [], {
      origin: "system",
      internal: true,
    });
    eng.push([
      {
        type: "submission",
        record: { type: "input", status: "placed", id: 2 },
      },
    ]);
    await tick(20);
    await rt.abort();
    await tick(50);
    expect(eng.submitted.map((s) => s.input)).toEqual(["start", "placed one", "held result"]);
  });

  it("keeps a message whose withdrawal is pumped before submit() returns", async () => {
    const { eng, rt } = await rig(0);
    await rt.submit("start", "steer", [], { origin: "owner" });
    let release!: () => void;
    eng.state.gate = new Promise<void>((r) => (release = r));
    const pending = rt.submit("raced", "steer", [], { origin: "owner" });
    await tick(1);
    await rt.abort(); // withdrawal record is pumped while submit is still awaiting the engine
    await tick(1);
    eng.state.gate = undefined;
    release();
    await pending;
    await tick(10);
    expect(eng.submitted.at(-1)?.input).toBe("raced");
    expect(eng.submitted.length).toBe(3); // start, the raced steer, its single re-send
  });

  it("a failing re-send emits an error quoting the text, retries once, then stops", async () => {
    const { eng, rt, events } = await rig(0);
    await rt.submit("start", "steer", [], { origin: "owner" });
    await rt.submit("precious", "steer", [], { origin: "owner" });
    eng.state.failSubmits = 2;
    const base = eng.state.attempts;
    await rt.abort();
    await tick(100);
    expect(eng.state.attempts - base).toBe(2);
    const lost = events.filter((e) => e.type === "error" && e.message.includes("precious"));
    expect(lost.length).toBe(2);
    await tick(500);
    expect(eng.state.attempts - base).toBe(2);
  });

  it("shows the owner an error when another wolf's message could not be sent again", async () => {
    const { eng, rt, events } = await rig(0);
    await rt.submit("start", "steer", [], { origin: "owner" });
    await rt.submit("peer note", "followUp", [], { origin: "agent" });
    eng.state.failSubmits = 2;
    await rt.abort();
    await tick(100);
    expect(events.flatMap((e) => (e.type === "error" ? [e.message] : []))).toEqual([
      "Could not re-send a queued message after the abort: it stays on file and is tried again after a restart.",
    ]);
  });

  it("carries attachments through a resubmit (same-named files from two messages)", async () => {
    const den = mkdtempSync(join(tmpdir(), "stall-att-"));
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3, 4]);
    const a = storeAttachment(den, "w/home", png, "image/png", "shot.png");
    const b = storeAttachment(den, "w/home", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 9, 9, 9, 9]), "image/png", "shot.png");
    const { eng, rt } = await rig(0, {}, den);
    await rt.submit("start", "steer", [], { origin: "owner" });
    await rt.submit("one", "steer", [{ id: a.id }], { origin: "owner" });
    await rt.submit("two", "steer", [{ id: b.id }, { id: a.id }], {
      origin: "owner",
    });
    await rt.abort();
    await tick(10);
    const input = eng.submitted.at(-1)!.input as Array<{
      type: string;
      text?: string;
    }>;
    expect(input.filter((p) => p.type === "image").length).toBe(2);
    expect(input[0].text).toContain("one\n\ntwo");
  });
});

describe("stall watchdog", () => {
  it("emits a stall error and aborts a silent turn; queued messages follow", async () => {
    const { eng, rt, events } = await rig(100);
    await rt.submit("start", "steer", [], { origin: "owner" });
    await rt.submit("while hung", "steer", [], { origin: "owner" });
    await tick(150);
    const [ev] = stalled(events);
    expect(ev).toBeDefined();
    expect((ev as { message: string }).message).toContain("Queued messages and card answers will follow");
    await tick(10);
    expect(eng.submitted.at(-1)?.input).toBe("while hung");
    expect(events.some((e) => e.type === "turn-end")).toBe(true);
  });

  it("resumes a silent home turn once, then stops with a message", async () => {
    const { eng, rt, events } = await rig(100, {}, undefined, "home");
    await rt.submit("start", "steer", [], { origin: "owner" });
    await tick(150);
    expect(eng.submitted.at(-1)).toEqual({
      input: expect.stringContaining("cut off after a silent stretch"),
      whenBusy: "reject",
    });
    await tick(1000);
    expect(eng.submitted).toHaveLength(2);
    expect(rt.isRunning).toBe(false);
    expect((stalled(events).at(-1) as { message: string }).message).toContain("Send a message to carry on");
  });

  it("queues the owner's waiting messages, together and in order, behind the resume", async () => {
    const { eng, rt } = await rig(100, {}, undefined, "home");
    await rt.submit("start", "steer", [], { origin: "owner" });
    await rt.submit("first", "steer", [], { origin: "owner" });
    await rt.submit("second", "steer", [], { origin: "owner" });
    await tick(150);
    expect(eng.submitted.slice(3)).toEqual([
      {
        input: expect.stringContaining("cut off after a silent stretch"),
        whenBusy: "reject",
      },
      { input: "first\n\nsecond", whenBusy: "followUp" },
    ]);
  });

  it("never resumes a turn the owner stopped, even when the watchdog fires before the abort ends", async () => {
    const { eng, rt, events } = await rig(100, {}, undefined, "home");
    await rt.submit("start", "steer", [], { origin: "owner" });
    let release!: () => void;
    eng.state.abortGate = new Promise<void>((r) => (release = r));
    await tick(60);
    const stop = rt.abort({ fromOwner: true });
    await tick(100);
    expect(stalled(events)).toHaveLength(1);
    release();
    await tick(10);
    await stop;
    expect(eng.submitted).toHaveLength(1);
    expect((stalled(events)[0] as { message: string }).message).not.toContain("resumed");
  });

  it("does not resume when the owner presses Stop after the abort, before the resumed turn starts", async () => {
    let gate: Promise<void> | undefined;
    const { eng, rt } = await rig(100, {}, undefined, "home", async () => gate);
    await rt.submit("start", "steer", [], { origin: "owner" });
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    await tick(150);
    expect(rt.isRunning).toBe(false);
    await rt.abort({ fromOwner: true });
    release();
    await tick(10);
    expect(eng.submitted).toHaveLength(1);
  });

  it("releases the owner's held messages, once and in order, when the resume fails", async () => {
    const { eng, rt } = await rig(100, {}, undefined, "home");
    await rt.submit("start", "steer", [], { origin: "owner" });
    await rt.submit("first", "steer", [], { origin: "owner" });
    await rt.submit("second", "steer", [], { origin: "owner" });
    eng.state.failSubmits = 1;
    await tick(150);
    expect(eng.submitted.slice(3).map((s) => s.input)).toEqual(["first\n\nsecond"]);
  });

  it("restores the normal limit once a compaction has ended without a summary", async () => {
    const { eng, rt, events } = await rig(100);
    await rt.submit("start", "steer", [], { origin: "owner" });
    eng.push([{ type: "compaction_start", taskId: 1 }]);
    await tick(1000);
    expect(stalled(events)).toEqual([]);
    eng.push([{ type: "compaction_end", taskId: 1 }]);
    await tick(250);
    expect(stalled(events)).toHaveLength(1);
  });

  it("does not promise queued messages when there are none", async () => {
    const { rt, events } = await rig(100);
    await rt.submit("start", "steer", [], { origin: "owner" });
    await tick(150);
    expect((stalled(events)[0] as { message: string }).message).not.toContain("Queued");
  });

  it("steers arriving during a silent turn do not keep it alive", async () => {
    const { rt, events } = await rig(100);
    await rt.submit("start", "steer", [], { origin: "owner" });
    await tick(60);
    await rt.submit("typing 1", "steer", [], { origin: "owner" });
    await tick(30);
    await rt.submit("typing 2", "steer", [], { origin: "owner" });
    await tick(30);
    expect(stalled(events).length).toBe(1);
  });

  it("does not trip while a tool runs; two parallel tools, one ending, still hold it", async () => {
    const { eng, rt, events } = await rig(100);
    await rt.submit("start", "steer", [], { origin: "owner" });
    eng.push([toolStart("t1"), toolStart("t2")]);
    await tick(300);
    eng.push([toolEnd("t1")]);
    await tick(300);
    expect(stalled(events).length).toBe(0);
    expect(rt.isRunning).toBe(true);
    eng.push([toolEnd("t2")]);
    await tick(250);
    expect(stalled(events).length).toBe(1);
  });

  it("an error + retry at ~90 s does not trip a 120 s watchdog", async () => {
    const { eng, rt, events } = await rig(120_000);
    await rt.submit("start", "steer", [], { origin: "owner" });
    await tick(90_000);
    eng.push([
      { type: "message_start", message: { role: "assistant", content: [] } },
      { type: "run_start", inputs: [1] },
    ]);
    await tick(100_000);
    expect(stalled(events).length).toBe(0);
    await tick(30_000);
    expect(stalled(events).length).toBe(1);
  });

  it("a tool still running in the snapshot of a reattach does not trip it", async () => {
    const { events } = await rig(100, {
      run: { inputs: [1] },
      tools: [{ callId: "t1", status: "running" }],
    });
    await tick(500);
    expect(stalled(events).length).toBe(0);
  });

  it("a wolfd restart mid-turn: the engine snapshot has no start time, so turnStartedAt is the resume time, in the detail and on the replayed turn-start", async () => {
    vi.setSystemTime(new Date("2026-10-27T12:00:00.000Z"));
    const { rt, events } = await rig(100_000, { run: { inputs: [1] } });
    const at = "2026-10-27T12:00:00.000Z";
    expect(rt.detail().turnStartedAt).toBe(at);
    expect(events.find((e) => e.type === "turn-start")).toMatchObject({
      startedAt: at,
    });
    await tick(60_000);
    expect(rt.detail().turnStartedAt).toBe(at); // stable while the turn runs
  });

  it("close() clears the timer", async () => {
    const { rt, events } = await rig(100);
    await rt.submit("start", "steer", [], { origin: "owner" });
    await rt.close();
    await tick(500);
    expect(stalled(events).length).toBe(0);
  });

  it("stallTimeoutMs 0 disables it", async () => {
    const { rt, events } = await rig(0);
    await rt.submit("start", "steer", [], { origin: "owner" });
    await tick(100_000);
    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(rt.isRunning).toBe(true);
  });
});

let tw: TestWolf | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await tw?.stop();
  tw = undefined;
});

describe("stalled parent turn and a finished subagent", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  it("the watchdog ends the hung turn and the held result is delivered", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const step: FauxResponseStep = async (ctx, options) => {
      const system = JSON.stringify(ctx.messages.filter((m) => m.role === "system"));
      const child = system.includes("You are the sub-agent");
      const last = ctx.messages[ctx.messages.length - 1];
      const text = typeof last.content === "string" ? last.content : (last.content as Array<{ type: string; text?: string }>).map((b) => b.text ?? "").join("");
      if (!child) {
        if (last.role === "toolResult") return fauxAssistantMessage("ok");
        if (text.startsWith("spawn:"))
          return fauxAssistantMessage(
            fauxToolCall("subagent", {
              agent: "tester",
              task: "SLOW work",
              name: "tester",
            }),
            { stopReason: "toolUse" },
          );
        if (text.startsWith("hang:")) {
          open();
          await new Promise<void>((r) => options?.signal?.addEventListener("abort", () => r()));
          return fauxAssistantMessage("aborted");
        }
        return fauxAssistantMessage("parent ack");
      }
      await gate;
      return fauxAssistantMessage("CHILD_RESULT_DONE");
    };
    tw = await startTestWolf({
      script: Array.from({ length: 40 }, () => step),
      env: { WOLFPACK_STALL_TIMEOUT_MS: "600" },
    });
    const dir = join(tw.root, "agent", "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "tester.md"),
      "---\nname: tester\ndescription: A scripted test agent\nmodel: fast\ntools: read, grep\n---\n\nYou are a test agent.\n",
    );
    await tw.client.submit(tw.home, "spawn: x", { whenBusy: "reject" });
    for await (const _ of tw.client.watchTurn(tw.home));
    await tw.client.submit(tw.home, "hang: now", { whenBusy: "reject" });
    const types: string[] = [];
    for await (const ev of tw.client.watchTurn(tw.home)) types.push(ev.type === "error" ? `error:${ev.message}` : ev.type);
    expect(types.some((t) => t.startsWith("error:Turn stalled"))).toBe(true);
    await vi.waitFor(
      async () => {
        const d = await tw!.client.getThread(tw!.home);
        expect(JSON.stringify(d.messages)).toContain("[delivery");
      },
      { timeout: 8000 },
    );
  });
});

describe("a compaction is not a stall", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  it("a blocking automatic compaction that outlasts the stall limit ends in a normal turn", async () => {
    let summaries = 0;
    let written = 0;
    const step: FauxResponseStep = async (ctx) => {
      if (!JSON.stringify(ctx.messages).includes("context summarization assistant")) return fauxAssistantMessage("ok");
      summaries++;
      await new Promise((r) => setTimeout(r, 1500));
      written++;
      return fauxAssistantMessage("the summary");
    };
    tw = await startTestWolf({
      script: Array.from({ length: 20 }, () => step),
      yaml: "compaction:\n  keepRecentTokens: 200\n  reserveTokens: 126000\n",
      env: { WOLFPACK_STALL_TIMEOUT_MS: "600" },
    });
    const events: Awaited<ReturnType<TestWolf["submit"]>> = [];
    for (let i = 0; i < 3 && summaries === 0; i++) events.push(...(await tw.submit("lamp ".repeat(1200))));
    expect(summaries).toBeGreaterThan(0);
    expect(written).toBe(summaries);
    expect(events.filter((e) => e.type === "error")).toEqual([]);
    expect(events.at(-1)).toMatchObject({
      type: "turn-end",
      reason: "complete",
    });
  });
});

describe("thread stream keepalive", () => {
  it("writes a ': ka' comment every 15s on an idle stream and stops when the client closes", async () => {
    const { rt } = await rig(0);
    await rt.submit("start", "steer", [], { origin: "owner" });
    const writes: string[] = [];
    let onClose: (() => void) | undefined;
    const res = {
      destroyed: false,
      writableEnded: false,
      writeHead() {},
      flushHeaders() {},
      write: (s: string) => {
        writes.push(s);
        return true;
      },
      end() {},
      on: (ev: string, fn: () => void) => {
        if (ev === "close") onClose = fn;
      },
    };
    rt.stream({ headers: {} } as never, res as never, new URL("http://t/stream"), "ab12");
    writes.length = 0;
    await tick(14_000);
    expect(writes.filter((w) => w === ": ka\n\n").length).toBe(0);
    await tick(2_000);
    expect(writes.filter((w) => w === ": ka\n\n").length).toBe(1);
    onClose?.();
    writes.length = 0;
    await tick(60_000);
    expect(writes).toEqual([]);
  });
});

describe("long tool visibility (work-wolfpack-mtoN31X)", () => {
  const running = (w: Array<{ type: string }>) =>
    w.filter((e) => e.type === "thread.tool-running") as unknown as Array<{
      data: {
        threadId: string;
        toolName: string;
        callId: string;
        seconds: number;
      };
    }>;
  const MIN = 60_000;

  it("emits thread.tool-running once a tool has run 5 min, repeats at most every 5 min whatever stallMs is, and never aborts the tool", async () => {
    const { eng, rt, events, wolfEvents } = await rig(30_000);
    await rt.submit("go", "steer", [], { origin: "owner" });
    eng.push([toolStart("t1")]);
    await tick(4 * MIN);
    expect(running(wolfEvents)).toEqual([]);
    await tick(2 * MIN);
    expect(running(wolfEvents)).toHaveLength(1);
    expect(running(wolfEvents)[0].data).toMatchObject({
      threadId: "w/home",
      toolName: "bash",
      callId: "t1",
    });
    expect(running(wolfEvents)[0].data.seconds).toBeGreaterThanOrEqual(300);
    await tick(3 * MIN); // 9 min: still inside the 5 min repeat window
    expect(running(wolfEvents)).toHaveLength(1);
    await tick(2 * MIN); // 11 min: second report
    expect(running(wolfEvents)).toHaveLength(2);
    expect(stalled(events)).toEqual([]);
  });

  it("stops reporting once the tool ends, and after an abort forgets it (no report for a tool that is gone)", async () => {
    const { eng, rt, wolfEvents } = await rig(30_000);
    await rt.submit("go", "steer", [], { origin: "owner" });
    eng.push([toolStart("t1")]);
    await tick(6 * MIN);
    expect(running(wolfEvents)).toHaveLength(1);
    await rt.abort();
    await tick(20 * MIN);
    expect(running(wolfEvents)).toHaveLength(1);
    await rt.submit("again", "steer", [], { origin: "owner" });
    await tick(20 * MIN);
    expect(running(wolfEvents)).toHaveLength(1);
  });
});
