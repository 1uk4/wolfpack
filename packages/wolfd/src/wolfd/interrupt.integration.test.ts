// wolfpack-test: no-cache
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadEvent } from "@wolfpack/protocol";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "./testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "./testing/test-wolf.js";

const wolves: TestWolf[] = [];
afterEach(async () => {
  for (const w of wolves.splice(0)) await w.stop();
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The model contexts (as text) each scripted step saw, so a test can check what the model was told. */
function reply(text: string, seen: string[]): FauxResponseStep {
  return (context) => {
    seen.push(JSON.stringify(context.messages));
    return fauxAssistantMessage(text);
  };
}

/** A wolf whose first model step runs `sleep 30` in a real bash; resolves once the shell has started. */
async function startSleep(tag: string, rest: FauxResponseStep[]) {
  const pidFile = join(mkdtempSync(join(tmpdir(), "cut-pid-")), "pid");
  const cmd = `echo partial-${tag}; echo $$ > ${pidFile}; sleep 30`;
  const tw = await startTestWolf({ script: [fauxAssistantMessage([fauxToolCall("bash", { command: cmd })], { stopReason: "toolUse" }), ...rest] });
  wolves.push(tw);
  await tw.client.submit(tw.home, "go", { whenBusy: "reject" });
  const events: ThreadEvent[] = [];
  const firstTurn = (async () => {
    for await (const e of tw.client.watchTurn(tw.home, { timeoutMs: 40_000 })) events.push(e);
  })();
  await vi.waitFor(() => expect(() => readFileSync(pidFile, "utf8")).not.toThrow(), { timeout: 10_000 });
  return { tw, events, firstTurn, pid: Number(readFileSync(pidFile, "utf8").trim()) };
}

const toolEnd = (events: ThreadEvent[]) => events.find((e) => e.type === "tool-end") as Extract<ThreadEvent, { type: "tool-end" }> | undefined;
const transcript = async (tw: TestWolf) => JSON.stringify((await tw.client.getThread(tw.home)).messages);
const stop = (tw: TestWolf) => tw.client.v1.threads.abort({ path: { id: tw.home } });

describe("owner interrupts cut the running tool at once", () => {
  it("Stop kills the process group, names the cut in the tool result and in the model's context, and ends with one stop line", async () => {
    const seen: string[] = [];
    const { tw, events, firstTurn, pid } = await startSleep("a", [reply("stopped while sleeping; state unknown", seen)]);
    const t0 = Date.now();
    await stop(tw);
    await firstTurn;
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(alive(pid)).toBe(false);
    const end = toolEnd(events);
    expect(end?.result).toContain("interrupted by owner (stop)");
    expect(end?.result).toContain("partial-a");
    await vi.waitFor(async () => expect(await transcript(tw)).toContain("stopped while sleeping"), { timeout: 10_000 });
    expect((await transcript(tw)).match(/stopped while sleeping/g)).toHaveLength(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("interrupted by owner (stop): bash"); // the note entry reached the model
    expect(seen[0]).toContain("State unknown: check it first");
  }, 30_000);

  it("Stop records the fallback line when the final step hangs", async () => {
    // Hangs like a stuck provider call, but gives up when its request is aborted (as a real HTTP request does).
    const hang: FauxResponseStep = (_c, options) => new Promise((_, rej) => options?.signal?.addEventListener("abort", () => rej(new Error("aborted"))));
    const seen: string[] = [];
    const { tw, firstTurn, pid } = await startSleep("b", [hang, reply("after the fallback", seen)]);
    await stop(tw);
    await firstTurn;
    expect(alive(pid)).toBe(false);
    await vi.waitFor(async () => expect(await transcript(tw)).toContain("stopped by owner; the cut command's state is unknown"), { timeout: 25_000 });
    // The recorded line is an assistant message in history: the next turn replays it to the provider without error.
    await tw.client.submit(tw.home, "next question", { whenBusy: "reject" });
    await vi.waitFor(async () => expect(await transcript(tw)).toContain("after the fallback"), { timeout: 10_000 });
    expect(seen[0]).toContain("stopped by owner; the cut command's state is unknown");
  }, 40_000);

  it("Steer cuts at once, tags the call (steer), tells the model and delivers the message exactly once", async () => {
    const seen: string[] = [];
    const { tw, events, firstTurn, pid } = await startSleep("c", [reply("got it", seen)]);
    const t0 = Date.now();
    await tw.client.submit(tw.home, "change course", { whenBusy: "steer" });
    await firstTurn;
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(alive(pid)).toBe(false);
    expect(toolEnd(events)?.result).toContain("interrupted by owner (steer)");
    await vi.waitFor(async () => expect((await transcript(tw)).match(/change course/g)).toHaveLength(1), { timeout: 10_000 });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].indexOf("interrupted by owner (steer)")).toBeGreaterThan(-1);
    expect(seen[0].indexOf("interrupted by owner (steer)")).toBeLessThan(seen[0].indexOf("change course"));
  }, 30_000);

  it("keeps cut state per engine: stopping one wolf leaves the other's command running and worded by its own call", async () => {
    const a = await startSleep("one", [reply("stopped while sleeping; state unknown", [])]);
    const b = await startSleep("two", [reply("stopped while sleeping; state unknown", [])]);
    await stop(a.tw);
    await a.firstTurn;
    expect(alive(a.pid)).toBe(false);
    expect(alive(b.pid)).toBe(true);
    await stop(b.tw);
    await b.firstTurn;
    expect(alive(b.pid)).toBe(false);
    expect(toolEnd(a.events)?.result).toContain("partial-one");
    expect(toolEnd(b.events)?.result).toContain("partial-two");
    expect(toolEnd(b.events)?.result).toContain("interrupted by owner (stop)");
  }, 40_000);

  /** A model step that waits for `gate` (or its request's abort), then answers. */
  const slow =
    (gate: Promise<void>, text: string): FauxResponseStep =>
    (_c, options) =>
      new Promise((res, rej) => {
        options?.signal?.addEventListener("abort", () => rej(new Error("aborted")));
        void gate.then(() => res(fauxAssistantMessage(text)));
      });
  const bashCall = (command: string) => fauxAssistantMessage([fauxToolCall("bash", { command })], { stopReason: "toolUse" });

  it("an owner message during the Stop final step gets a turn with its tools on", async () => {
    const marker = join(mkdtempSync(join(tmpdir(), "cut-mark-")), "ran");
    const late = new Promise<void>((r) => setTimeout(r, 1500));
    const { tw, firstTurn } = await startSleep("d", [
      slow(late, "stopped while sleeping; state unknown"),
      bashCall(`echo ok > ${marker}`),
      fauxAssistantMessage("done after stop"),
    ]);
    await stop(tw);
    await firstTurn;
    await tw.client.submit(tw.home, "carry on", { whenBusy: "followUp" }); // queued behind the final step, which is still running
    await vi.waitFor(async () => expect(await transcript(tw)).toContain("done after stop"), { timeout: 15_000 });
    expect(readFileSync(marker, "utf8").trim()).toBe("ok"); // the next turn's bash ran: tools were back on
  }, 40_000);

  it("the Stop fallback timeout leaves a newer owner turn alone", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const never = new Promise<void>(() => {});
    const { tw, firstTurn } = await startSleep("e", [slow(never, "never"), slow(gate, "newer turn finished")]);
    await stop(tw);
    await firstTurn;
    await tw.client.submit(tw.home, "new request", { whenBusy: "steer" }); // cuts the hung final step and starts a newer turn
    await new Promise((r) => setTimeout(r, 17_000)); // past the 15 s final-step timeout
    release();
    await vi.waitFor(async () => expect(await transcript(tw)).toContain("newer turn finished"), { timeout: 10_000 });
    expect(await transcript(tw)).not.toContain("stopped by owner; the cut command's state is unknown");
  }, 50_000);

  it("two owner steers at once are both delivered, in order", async () => {
    const { tw, firstTurn } = await startSleep("f", [fauxAssistantMessage("ra"), fauxAssistantMessage("rb"), fauxAssistantMessage("rc")]);
    const a = tw.client.submit(tw.home, "steer-A", { whenBusy: "steer" });
    const b = tw.client.submit(tw.home, "steer-B", { whenBusy: "steer" });
    await Promise.all([a, b]);
    await firstTurn;
    await vi.waitFor(async () => expect((await transcript(tw)).match(/steer-B/g)).toHaveLength(1), { timeout: 15_000 });
    const t = await transcript(tw);
    expect(t.match(/steer-A/g)).toHaveLength(1);
    expect(t.indexOf("steer-A")).toBeLessThan(t.indexOf("steer-B"));
  }, 40_000);

  it("a Steer runs before the earlier queued follow-up, which is kept and delivered once after it", async () => {
    const { tw, firstTurn } = await startSleep("g", [fauxAssistantMessage("r1"), fauxAssistantMessage("r2"), fauxAssistantMessage("r3")]);
    await tw.client.submit(tw.home, "earlier-follow-up", { whenBusy: "followUp" });
    await tw.client.submit(tw.home, "the-steer", { whenBusy: "steer" });
    await firstTurn;
    await vi.waitFor(
      async () => {
        const t = await transcript(tw);
        expect(t.match(/earlier-follow-up/g)).toHaveLength(1);
        expect(t.match(/the-steer/g)).toHaveLength(1);
      },
      { timeout: 15_000 },
    );
    // Accepted order: a steer means "now", so the steer runs first and the earlier follow-up after it, each exactly once.
    const t = await transcript(tw);
    expect(t.indexOf("the-steer")).toBeLessThan(t.indexOf("earlier-follow-up"));
  }, 40_000);

  it("an owner steer during the Stop final step cancels it, restores the tools and runs the next turn's bash", async () => {
    const marker = join(mkdtempSync(join(tmpdir(), "cut-mark-")), "ran");
    const never = new Promise<void>(() => {}); // the final step is held until the steer arrives
    const { tw, firstTurn } = await startSleep("h", [slow(never, "never"), bashCall(`echo ok > ${marker}`), fauxAssistantMessage("steer turn done")]);
    await stop(tw);
    await firstTurn;
    await tw.client.submit(tw.home, "now do this", { whenBusy: "steer" });
    await vi.waitFor(async () => expect(await transcript(tw)).toContain("steer turn done"), { timeout: 15_000 });
    expect(readFileSync(marker, "utf8").trim()).toBe("ok");
  }, 40_000);

  it("a non-owner steer waits for the round (the tool is not cut) and is acked steered; the owner steer is acked started", async () => {
    const seen: string[] = [];
    const pidFile = join(mkdtempSync(join(tmpdir(), "cut-pid-")), "pid");
    const tw = await startTestWolf({
      script: [bashCall(`echo $$ > ${pidFile}; sleep 2; echo finished-round`), reply("handled", seen)],
    });
    wolves.push(tw);
    await tw.client.submit(tw.home, "go", { whenBusy: "reject" });
    await vi.waitFor(() => expect(() => readFileSync(pidFile, "utf8")).not.toThrow(), { timeout: 10_000 });
    // The engine seam without `interrupt` is what handoffs, subagent deliveries and system notes use.
    const ack = await tw.wolf.conversation.submit({ input: "from a subagent", whenBusy: "steer" });
    expect(ack.disposition).toBe("steered");
    await vi.waitFor(() => expect(seen).toHaveLength(1), { timeout: 15_000 });
    expect(seen[0]).toContain("finished-round"); // the round completed before the steer was placed
    expect(seen[0]).not.toContain("interrupted by owner");
    expect(seen[0]).toContain("from a subagent");
  }, 40_000);

  it("an owner message sent the instant Stop returns (inside the tools-off change) still gets its tools", async () => {
    const marker = join(mkdtempSync(join(tmpdir(), "cut-mark-")), "ran");
    const { tw, firstTurn } = await startSleep("i", [bashCall(`echo ok > ${marker}`), fauxAssistantMessage("tools were on")]);
    const conv = tw.wolf.conversation;
    await conv.abort({ stop: true });
    await conv.submit({ input: "right away", whenBusy: "reject" }); // no await in between: the final step is still switching its tools off
    await firstTurn;
    await vi.waitFor(async () => expect(await transcript(tw)).toContain("tools were on"), { timeout: 15_000 });
    expect(readFileSync(marker, "utf8").trim()).toBe("ok");
  }, 40_000);

  it("an owner steer while the model is generating (no tool running) aborts nothing and is delivered once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: string[] = [];
    const tw = await startTestWolf({ script: [slow(gate, "first answer"), reply("second answer", seen)] });
    wolves.push(tw);
    await tw.client.submit(tw.home, "go", { whenBusy: "reject" });
    const ack = await tw.client.submit(tw.home, "mid-generation", { whenBusy: "steer" });
    expect(ack.disposition).toBe("steered"); // not cut: placed at the next boundary
    release();
    await vi.waitFor(async () => expect(await transcript(tw)).toContain("second answer"), { timeout: 10_000 });
    const t = await transcript(tw);
    expect(t).toContain("first answer"); // the step in flight was not thrown away
    expect(t.match(/mid-generation/g)).toHaveLength(1);
    expect(seen[0]).not.toContain("interrupted by owner");
  }, 30_000);
});
