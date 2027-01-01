/** A child that finishes after a steer is `done`, never stopped by the operator (regression for a spurious owner stop). */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../../testing/test-wolf.js";

let tw: TestWolf | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
});

const PROFILE = "---\nname: tester\ndescription: A scripted test agent\nmodel: fast\ntools: read, grep\n---\n\nYou are a test agent.\n";

describe("steer to a running child, then it finishes", () => {
  it("ends done with no operator stop, even with a console client following its stream to the end", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const step: FauxResponseStep = async (ctx, options) => {
      const system = JSON.stringify(ctx.messages.filter((m) => m.role === "system"));
      const child = system.includes("You are the sub-agent");
      const last = ctx.messages[ctx.messages.length - 1];
      const text = typeof last.content === "string" ? last.content : (last.content as Array<{ type: string; text?: string }>).map((b) => b.text ?? "").join("");
      const tool = (name: string, args: Record<string, string>) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
      if (!child) {
        if (last.role === "toolResult") return fauxAssistantMessage("ok");
        if (text.startsWith("spawn:")) return tool("subagent", { agent: "tester", task: "SLOW work", name: "tester" });
        if (text.startsWith("message:")) return tool("subagent_message", { name: "tester", message: "Correction: use main" });
        return fauxAssistantMessage("parent ack");
      }
      if (last.role === "user" && text.includes("SLOW")) {
        await Promise.race([gate, new Promise<void>((r) => options?.signal?.addEventListener("abort", () => r()))]);
      }
      return fauxAssistantMessage(`CHILD_RESULT(${text.slice(0, 30)})`);
    };
    tw = await startTestWolf({ script: Array.from({ length: 40 }, () => step) });
    const dir = join(tw.root, "agent", "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "tester.md"), PROFILE);

    await tw.client.submit(tw.home, "spawn: x", { whenBusy: "reject" });
    for await (const _ of tw.client.watchTurn(tw.home));
    const [child] = await tw.client.listChildren!(tw.home);
    // a console client attached to the child's stream
    const frames: string[] = [];
    void (async () => {
      for await (const ev of tw!.client.watchTurn(child.id)) frames.push(ev.type);
    })().catch(() => {});
    await tw.client.submit(tw.home, "message: go", { whenBusy: "reject" });
    for await (const _ of tw.client.watchTurn(tw.home));
    open();
    // the console detaches the moment the turn ends
    await vi.waitFor(async () => expect(frames).toContain("turn-end"), { timeout: 5000 });
    await vi.waitFor(async () => expect((await tw!.client.listChildren!(tw!.home))[0].state).not.toBe("running"), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 300));
    const ledger = await tw.client.getLedger!(child.id);
    expect((await tw.client.listChildren!(tw.home))[0].state).toBe("done");
    expect(ledger.some((e) => e.kind === "stop")).toBe(false);
    // the steer ran as its own turn, and the owner task was released once nothing was left to run
    expect(ledger.map((e) => `${e.from}:${e.kind}`)).toEqual(["parent:brief", "parent:steer", "child:result", "child:result"]);
    const rec = () => (tw!.wolf.server as unknown as { registry: { childSet: { records: Array<{ ownerTaskId?: string }> } } }).registry.childSet.records[0];
    await vi.waitFor(() => expect(rec().ownerTaskId).toBeFalsy());
  });
});

type Mgr = { port: { thread(id: string): { abort(): Promise<void> } | undefined } };
const sup = (w: TestWolf) => (w.wolf.server as unknown as { subagents: { ctx: Mgr; abortFromOwner(id: string): Promise<void> } }).subagents;
const mgr = (w: TestWolf) => sup(w).ctx;

/** A wolf whose child calls a tool, then holds its next model call until the gate opens (so a steer lands mid-run). */
async function bootToolChild(env?: Record<string, string>): Promise<{ w: TestWolf; open: () => void; childId: string }> {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const step: FauxResponseStep = async (ctx, options) => {
    const child = JSON.stringify(ctx.messages.filter((m) => m.role === "system")).includes("You are the sub-agent");
    const last = ctx.messages[ctx.messages.length - 1]!;
    const text = typeof last.content === "string" ? last.content : (last.content as Array<{ type: string; text?: string }>).map((b) => b.text ?? "").join("");
    if (!child) {
      if (last.role === "toolResult") return fauxAssistantMessage("spawned");
      if (text.startsWith("spawn:"))
        return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "SLOW work", name: "tester" }), { stopReason: "toolUse" });
      return fauxAssistantMessage("parent ack");
    }
    if (last.role === "user") return fauxAssistantMessage(fauxToolCall("grep", { pattern: "x", path: "." }), { stopReason: "toolUse" });
    await Promise.race([gate, new Promise<void>((r) => options?.signal?.addEventListener("abort", () => r()))]);
    if (options?.signal?.aborted) return fauxAssistantMessage("", { stopReason: "aborted" });
    return fauxAssistantMessage("The first attempt failed. I'll retry. FINAL_REPORT");
  };
  const w = await startTestWolf({ script: Array.from({ length: 40 }, () => step), ...(env ? { env } : {}) });
  tw = w;
  const dir = join(w.root, "agent", "agents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "tester.md"), PROFILE);
  await w.client.submit(w.home, "spawn: x", { whenBusy: "reject" });
  for await (const _ of w.client.watchTurn(w.home));
  const [child] = await w.client.listChildren!(w.home);
  return { w, open, childId: child!.id };
}
const entries = async (w: TestWolf, id: string) => (await w.client.getLedger!(id)).map((e) => `${e.from}:${e.kind}`);

describe("a steer delivered into the running turn", () => {
  it("is consumed by that run; the child ends done with no stop entry", async () => {
    const { w, open, childId } = await bootToolChild();
    await new Promise((r) => setTimeout(r, 150)); // the child is past its tool call, holding its next model call
    await w.client.submit(childId, "Correction: ignore the absolute path", { whenBusy: "steer" });
    await w.client.submit(w.home, "noop", { whenBusy: "followUp" }).catch(() => {});
    open();
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home))[0]!.state).toBe("done"), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 600));
    expect((await w.client.listChildren!(w.home))[0]!.state).toBe("done");
    expect((await entries(w, childId)).filter((e) => e.endsWith(":stop") || e.endsWith(":error"))).toEqual([]);
  });
});

describe("what counts as a stop", () => {
  it("an abort nobody requested is an error entry, not an operator stop", async () => {
    const { w, childId } = await bootToolChild();
    await new Promise((r) => setTimeout(r, 150));
    await mgr(w).port.thread(childId)!.abort();
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home))[0]!.state).toBe("failed"), { timeout: 5000 });
    const e = await entries(w, childId);
    expect(e).toContain("system:error");
    expect(e.some((x) => x.endsWith(":stop"))).toBe(false);
  });

  it("an abort of a continuation after a delivered result keeps the child done (error entry, no stop)", async () => {
    const { w, childId, open } = await bootToolChild();
    open();
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home))[0]!.state).toBe("done"), { timeout: 5000 });
    // a run that starts after the result, with no new input from the parent or owner
    const m = mgr(w) as unknown as { port: { thread(id: string): { conv: { submit(o: unknown): Promise<unknown> } } } };
    await m.port.thread(childId).conv.submit({ input: "continue", whenBusy: "steer" });
    await mgr(w).port.thread(childId)!.abort();
    await new Promise((r) => setTimeout(r, 400));
    expect((await w.client.listChildren!(w.home))[0]!.state).toBe("done");
    const e = await entries(w, childId);
    expect(e).toContain("system:error");
    expect(e.some((x) => x.endsWith(":stop"))).toBe(false);
  });

  const IDLE = "Claude connection lost: no message from Claude Code for 90 s (idle timeout), query killed";
  const idleKill = async (w: TestWolf, childId: string) => {
    const t = mgr(w).port.thread(childId) as unknown as { abort(): Promise<void>; emit(e: unknown): void; running?: { turnId: string } };
    t.emit({ type: "error", turnId: t.running?.turnId ?? "t", message: IDLE });
    await t.abort();
  };

  it("an idle-timeout kill is retried once automatically; the child then finishes done", async () => {
    const { w, childId, open } = await bootToolChild();
    await new Promise((r) => setTimeout(r, 150));
    await idleKill(w, childId);
    await vi.waitFor(async () => expect((await w.client.getLedger!(childId)).some((e) => e.kind === "steer" || e.kind === "resume")).toBe(true), {
      timeout: 5000,
    });
    open();
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home))[0]!.state).toBe("done"), { timeout: 5000 });
    const ledger = await w.client.getLedger!(childId);
    expect(ledger.some((e) => e.kind === "error" && /90 s idle timeout/.test(e.text ?? ""))).toBe(true);
    // the resume tells the child to look before repeating anything
    const steer = ledger.find((e) => e.kind === "steer" || e.kind === "resume")?.text ?? "";
    expect(steer).toMatch(/git status/);
    expect(steer).toMatch(/do not repeat a commit, push or merge that already happened/);
  });

  const resumeTexts = async (w: TestWolf, id: string) =>
    (await w.client.getLedger!(id)).filter((e) => e.kind === "steer" || e.kind === "resume").map((e) => e.text ?? "");
  const errorTexts = async (w: TestWolf, id: string) => (await w.client.getLedger!(id)).filter((e) => e.kind === "error").map((e) => e.text ?? "");

  it("a real stall-watchdog abort is resumed once with a neutral nudge and named as a stall, not as the 90 s idle timeout", async () => {
    const { w, childId } = await bootToolChild({ WOLFPACK_STALL_TIMEOUT_MS: "400" });
    await vi.waitFor(async () => expect((await resumeTexts(w, childId)).length).toBe(1), { timeout: 5000 });
    const nudge = (await resumeTexts(w, childId))[0]!;
    expect(nudge).toMatch(/git status/);
    expect(nudge).toMatch(/do not repeat a commit, push or merge that already happened/);
    expect(nudge).not.toMatch(/90 s/);
    const errs = await errorTexts(w, childId);
    expect(errs.some((t) => /stall watchdog/.test(t))).toBe(true);
    expect(errs.some((t) => /90 s idle timeout|although nobody stopped it|without a stop request/.test(t))).toBe(false);
  });

  it("a second real stall fails the child, naming the stall watchdog twice", async () => {
    const { w, childId } = await bootToolChild({ WOLFPACK_STALL_TIMEOUT_MS: "400" });
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home))[0]!.state).toBe("failed"), { timeout: 8000 });
    const errs = await errorTexts(w, childId);
    expect(errs.some((t) => /killed by the stall watchdog twice/.test(t))).toBe(true);
    expect(errs.some((t) => /90 s idle timeout|although nobody stopped it/.test(t))).toBe(false);
  });

  it("one idle kill then one real stall still fails on the second, naming both causes", async () => {
    const { w, childId } = await bootToolChild({ WOLFPACK_STALL_TIMEOUT_MS: "1500" });
    await new Promise((r) => setTimeout(r, 150));
    await idleKill(w, childId);
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home))[0]!.state).toBe("failed"), { timeout: 8000 });
    const errs = await errorTexts(w, childId);
    expect(errs.some((t) => /killed twice: first by the 90 s idle timeout, then by the stall watchdog/.test(t))).toBe(true);
  });

  it("a stale idle error from an earlier turn does not make a later unrelated abort read as an idle kill", async () => {
    const { w, childId } = await bootToolChild();
    await new Promise((r) => setTimeout(r, 150));
    const t = mgr(w).port.thread(childId) as unknown as { abort(): Promise<void>; emit(e: unknown): void };
    t.emit({ type: "error", turnId: "old", message: IDLE });
    t.emit({ type: "turn-start", turnId: "new" });
    await t.abort();
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home))[0]!.state).toBe("failed"), { timeout: 5000 });
    const texts = (await w.client.getLedger!(childId)).map((e) => e.text ?? "");
    expect(texts.some((x) => /without a stop request/.test(x))).toBe(true);
    expect(texts.some((x) => /idle timeout/.test(x))).toBe(false);
  });

  it("a failed idle resume settles the child as failed with the reason, instead of leaving it running", async () => {
    const { w, childId } = await bootToolChild();
    await new Promise((r) => setTimeout(r, 150));
    const m = mgr(w) as unknown as { send(...a: unknown[]): Promise<unknown> };
    vi.spyOn(m, "send").mockRejectedValueOnce(new Error("thread gone"));
    await idleKill(w, childId);
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home))[0]!.state).toBe("failed"), { timeout: 5000 });
    expect((await w.client.getLedger!(childId)).some((e) => /resume failed: thread gone/.test(e.text ?? ""))).toBe(true);
  });

  it("a second idle-timeout kill fails the child with the idle message, not 'aborted although nobody stopped it'", async () => {
    const { w, childId } = await bootToolChild();
    await new Promise((r) => setTimeout(r, 150));
    await idleKill(w, childId);
    await vi.waitFor(async () => expect((await w.client.getLedger!(childId)).some((e) => e.kind === "steer" || e.kind === "resume")).toBe(true), {
      timeout: 5000,
    });
    await idleKill(w, childId);
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home))[0]!.state).toBe("failed"), { timeout: 5000 });
    const texts = (await w.client.getLedger!(childId)).map((e) => e.text ?? "");
    expect(texts.some((t) => /killed by the 90 s idle timeout twice/.test(t))).toBe(true);
    expect(texts.some((t) => /although nobody stopped it/.test(t))).toBe(false);
  });

  it("an explicit operator stop still stops the child", async () => {
    const { w, childId } = await bootToolChild();
    await new Promise((r) => setTimeout(r, 150));
    await sup(w).abortFromOwner(childId);
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home))[0]!.state).toBe("stopped"), { timeout: 5000 });
    expect(await entries(w, childId)).toContain("owner:stop");
  });
});

describe("an owner steer that cuts a child's running tool", () => {
  it("is a requested interrupt: the child ends done, with no stop or error entry", async () => {
    let seen = 0;
    const step: FauxResponseStep = async (ctx) => {
      const child = JSON.stringify(ctx.messages.filter((m) => m.role === "system")).includes("You are the sub-agent");
      const last = ctx.messages[ctx.messages.length - 1]!;
      const text = typeof last.content === "string" ? last.content : (last.content as Array<{ type: string; text?: string }>).map((b) => b.text ?? "").join("");
      if (!child) {
        if (last.role === "toolResult") return fauxAssistantMessage("spawned");
        if (text.startsWith("spawn:"))
          return fauxAssistantMessage(fauxToolCall("subagent", { agent: "runner", task: "SLEEP work", name: "runner" }), { stopReason: "toolUse" });
        return fauxAssistantMessage("parent ack");
      }
      if (last.role === "user" && text.includes("SLEEP") && seen++ === 0)
        return fauxAssistantMessage(fauxToolCall("bash", { command: "sleep 30" }), { stopReason: "toolUse" });
      return fauxAssistantMessage("CHILD_DONE");
    };
    const w = await startTestWolf({ script: Array.from({ length: 40 }, () => step) });
    tw = w;
    const dir = join(w.root, "agent", "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "runner.md"), PROFILE.replace("name: tester", "name: runner").replace("tools: read, grep", "tools: read, grep, bash"));
    await w.client.submit(w.home, "spawn: x", { whenBusy: "reject" });
    for await (const _ of w.client.watchTurn(w.home));
    const [child] = await w.client.listChildren!(w.home);
    await new Promise((r) => setTimeout(r, 800)); // the child is inside its sleep
    const t0 = Date.now();
    await w.client.submit(child!.id, "Change of plan", { whenBusy: "steer" });
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home))[0]!.state).toBe("done"), { timeout: 8000 });
    expect(Date.now() - t0).toBeLessThan(8000);
    await new Promise((r) => setTimeout(r, 400));
    expect((await w.client.listChildren!(w.home))[0]!.state).toBe("done");
    expect((await entries(w, child!.id)).filter((e) => e.endsWith(":stop") || e.endsWith(":error"))).toEqual([]);
  }, 30_000);
});

describe("a sub-agent's result queued into the turn the owner stops", () => {
  it.each([
    ["", false],
    [", even when that sub-agent cannot be attached any more", true],
  ])(
    "waits, also over a restart, for the parent's next turn and then arrives once%s",
    async (_name, lost) => {
      let finishChild!: () => void;
      const childGate = new Promise<void>((r) => (finishChild = r));
      let parentBusy = false;
      let turns = 0;
      const step: FauxResponseStep = async (ctx, options) => {
        const child = JSON.stringify(ctx.messages.filter((m) => m.role === "system")).includes("You are the sub-agent");
        const last = ctx.messages[ctx.messages.length - 1]!;
        const text =
          typeof last.content === "string" ? last.content : (last.content as Array<{ type: string; text?: string }>).map((b) => b.text ?? "").join("");
        if (child) {
          await childGate;
          return fauxAssistantMessage("CHILD_REPORT");
        }
        turns++;
        if (last.role === "toolResult") return fauxAssistantMessage("spawned");
        if (text.startsWith("spawn:"))
          return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "work", name: "tester" }), { stopReason: "toolUse" });
        if (text.startsWith("busy:")) {
          parentBusy = true;
          await new Promise<void>((r) => options?.signal?.addEventListener("abort", () => r()));
          return fauxAssistantMessage("", { stopReason: "aborted" });
        }
        return fauxAssistantMessage("parent ack");
      };
      const root = mkdtempSync(join(tmpdir(), "stop-delivery-"));
      const boot = async () => (tw = await startTestWolf({ root, script: Array.from({ length: 20 }, () => step) }));
      const userTexts = async () => (await tw!.client.getThread(tw!.home)).messages.filter((m) => m.role === "user").map((m) => m.text);
      const delivered = async () => (await userTexts()).filter((t) => t.includes("CHILD_REPORT")).length;
      // Every delivery attempt for the parent so far has run to its end.
      const drained = () => (mgr(tw!) as unknown as { chains: Map<string, Promise<void>> }).chains.get(tw!.home);
      try {
        let w = await boot();
        mkdirSync(join(root, "agent", "agents"), { recursive: true });
        writeFileSync(join(root, "agent", "agents", "tester.md"), PROFILE);
        await w.client.submit(w.home, "spawn: x", { whenBusy: "reject" });
        for await (const _ of w.client.watchTurn(w.home));
        const [c] = await w.client.listChildren!(w.home);
        await w.client.submit(w.home, "busy: y", { whenBusy: "reject" });
        await vi.waitFor(() => expect(parentBusy).toBe(true));
        // the result comes in while the parent's turn runs
        finishChild();
        const waiting = () => (mgr(w) as unknown as { records: { outbox: unknown[] }[] }).records[0]!.outbox.length;
        await vi.waitFor(() => expect(waiting()).toBe(1));
        await fetch(`${w.url}/v1/threads/${encodeURIComponent(w.home)}/abort`, { method: "POST" });
        const before = turns;
        await drained();
        expect([turns - before, await delivered()]).toEqual([0, 0]);
        const den = w.wolf.config.den;
        await w.stop();
        if (lost) {
          const file = join(den, "wolfd", "child-threads.json");
          const saved = readFileSync(file, "utf8");
          expect(saved).toContain(c!.id);
          writeFileSync(file, saved.replace(/"conversationId":\s*"[^"]*"/g, '"conversationId":"999999"'));
        }
        w = await boot();
        await drained();
        expect(await delivered()).toBe(0);
        await w.client.submit(w.home, "carry on", { whenBusy: "reject" });
        await vi.waitFor(async () => expect(await delivered()).toBe(1), { timeout: 10_000 });
        const texts = await userTexts();
        expect(texts.findIndex((t) => t.includes("carry on"))).toBeLessThan(texts.findIndex((t) => t.includes("CHILD_REPORT")));
      } finally {
        await tw?.stop();
        tw = undefined;
        rmSync(root, { recursive: true, force: true });
      }
    },
    40_000,
  );
});
