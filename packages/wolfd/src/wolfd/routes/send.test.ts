import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineExtension, defineTool, type Extension } from "@earendil-works/pi-durable";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../testing/scripted-model.js";
import { plainCall, plainCardExtension } from "../testing/test-ask-call.js";
import { ThreadRuntime } from "../threads/thread.js";
import { startTestWolf, type TestWolf, type TestWolfOptions } from "../testing/test-wolf.js";

let tw: TestWolf | undefined;
const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await tw?.stop();
  tw = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tmp = () => (dirs.push(mkdtempSync(join(tmpdir(), "send-"))), dirs.at(-1)!);
const toolUse = (name: string, args: object = {}) => fauxAssistantMessage([fauxToolCall(name, args as never)], { stopReason: "toolUse" });
const askStep = () => fauxAssistantMessage([plainCall({ question: "Q" })], { stopReason: "toolUse" });

/** A tool that holds the turn open until released (or cut by a steer). */
function gate(name = "gate") {
  let release!: () => void;
  const open = new Promise<void>((r) => (release = r));
  let started = false;
  const extension = defineExtension({
    name,
    tools: [
      defineTool({
        name,
        description: "wait",
        parameters: { type: "object" as const, properties: {}, required: [] },
        async execute(_args, _api, ctx) {
          started = true;
          const signal = ctx.abortSignal;
          await Promise.race([open, new Promise<void>((r) => signal?.addEventListener("abort", () => r()))]);
          return { output: [{ type: "text" as const, text: "open" }] };
        },
      }),
    ],
  });
  return { extension, release: () => release(), started: () => vi.waitFor(() => expect(started).toBe(true)) };
}

const start = async (script: FauxResponseStep[], more: Extension[] = [], opts: Partial<TestWolfOptions> = {}) =>
  (tw = await startTestWolf({ script, hooks: { extensions: (rt) => [plainCardExtension(rt), ...more] }, ...opts }));

async function send(requestId: string, text: string, body: object = {}): Promise<unknown> {
  const res = await fetch(`${tw!.url}/v1/wolves/testwolf/send`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wolf: "testwolf", requestId, text, ...body }),
  });
  expect(res.status).toBe(200);
  return res.json();
}
const accepted = { outcome: "accepted" };
const thread = () => tw!.client.getThread(tw!.home);
const userTexts = async () => (await thread()).messages.filter((m) => m.role === "user").map((m) => m.text);
const settled = (calls: number) =>
  vi.waitFor(async () => {
    expect(tw!.scripted.faux.state.callCount).toBe(calls);
    expect((await thread()).busy).toBe(false);
  });
const setSteer = (steer: boolean) => {
  const dir = join(tw!.wolf.config.den!, "wolfd");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "home-settings.json"), JSON.stringify({ steer }));
};

describe("a sent message", () => {
  it("starts a turn on an idle home chat, as typed and unmarked", async () => {
    await start([fauxAssistantMessage("pong")]);
    expect(await send("a", "  ping [x]  ")).toEqual(accepted);
    await settled(1);
    expect((await thread()).messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "  ping [x]  "],
      ["assistant", "pong"],
    ]);
  });

  it.each([
    ["on", true],
    ["unset", undefined],
    ["off", false],
  ])("while the wolf works, with steer %s, goes into the turn or after it", async (_name, steer) => {
    const g = gate();
    await start([toolUse("gate"), fauxAssistantMessage("first"), fauxAssistantMessage("second")], [g.extension]);
    if (steer !== undefined) setSteer(steer);
    await tw!.client.submit(tw!.home, "go", { whenBusy: "reject" });
    await g.started();
    expect(await send("a", "extra")).toEqual(accepted);
    g.release();
    await settled(steer === false ? 3 : 2);
    const seen = (await thread()).messages.map((m) => m.text);
    // steer: the model's next reply comes after the message; follow-up: the running turn replies first
    expect(seen.indexOf("extra") < seen.indexOf("first")).toBe(steer !== false);
  });

  it("supersedes an open card with the usual note", async () => {
    let seen = "";
    await start([
      askStep(),
      (context) => {
        seen = JSON.stringify(context.messages.filter((m) => m.role === "user").at(-1));
        return fauxAssistantMessage("ok");
      },
    ]);
    await tw!.submit("go");
    expect((await thread()).pendingCards).toHaveLength(1);
    expect(await send("a", "do X instead")).toEqual(accepted);
    await settled(2);
    expect((await thread()).pendingCards).toBeUndefined();
    expect(seen).toContain("superseded");
    expect(await userTexts()).toEqual(["go", "do X instead"]);
  });

  it("queued as a follow-up before a card is raised in the same turn, supersedes that card with no note", async () => {
    const g = gate();
    let seen = "";
    await start(
      [
        toolUse("gate"),
        askStep(),
        (context) => {
          seen = JSON.stringify(context.messages.filter((m) => m.role === "user").at(-1));
          return fauxAssistantMessage("after");
        },
      ],
      [g.extension],
    );
    setSteer(false);
    await tw!.client.submit(tw!.home, "go", { whenBusy: "reject" });
    await g.started();
    expect(await send("a", "extra")).toEqual(accepted);
    g.release();
    await settled(3);
    expect((await thread()).pendingCards).toBeUndefined();
    expect(seen).toContain("extra");
    expect(seen).not.toContain("superseded");
  });

  it("is taken once: repeated while queued, after it was answered, and with a newer card open", async () => {
    const g = gate();
    await start([toolUse("gate"), fauxAssistantMessage("first"), fauxAssistantMessage("second"), askStep()], [g.extension]);
    setSteer(false);
    await tw!.client.submit(tw!.home, "go", { whenBusy: "reject" });
    await g.started();
    expect(await send("a", "extra")).toEqual(accepted);
    expect(await send("a", "extra")).toEqual(accepted); // queued
    g.release();
    await settled(3);
    expect(await send("a", "extra")).toEqual(accepted); // done
    await tw!.submit("ask me");
    expect((await thread()).pendingCards).toHaveLength(1);
    expect(await send("a", "extra")).toEqual(accepted);
    expect((await thread()).pendingCards).toHaveLength(1);
    expect(await userTexts()).toEqual(["go", "extra", "ask me"]);
    expect(tw!.scripted.faux.state.callCount).toBe(4);
  });

  it("repeated while still queued leaves a card raised since then open", async () => {
    const first = gate();
    const second = gate("hold");
    const both = fauxAssistantMessage([plainCall({ question: "Q" }), fauxToolCall("hold", {})], { stopReason: "toolUse" });
    await start([toolUse("gate"), both, fauxAssistantMessage("after")], [first.extension, second.extension]);
    setSteer(false);
    await tw!.client.submit(tw!.home, "go", { whenBusy: "reject" });
    await first.started();
    expect(await send("a", "extra")).toEqual(accepted);
    first.release();
    await second.started();
    await vi.waitFor(async () => expect((await thread()).pendingCards).toHaveLength(1));
    expect(await send("a", "extra")).toEqual(accepted);
    expect((await thread()).pendingCards).toHaveLength(1);
    second.release();
    await settled(3);
    expect(await userTexts()).toEqual(["go", "extra"]);
  });

  it("is taken once when two copies arrive together", async () => {
    await start([fauxAssistantMessage("pong"), fauxAssistantMessage("again")]);
    expect(await Promise.all([send("a", "ping"), send("a", "ping")])).toEqual([accepted, accepted]);
    await settled(1);
    expect(await userTexts()).toEqual(["ping"]);
  });

  it("supersedes open cards only once when two copies arrive together", async () => {
    const first = gate();
    const second = gate("hold");
    const both = fauxAssistantMessage([plainCall({ question: "Q" }), fauxToolCall("hold", {})], { stopReason: "toolUse" });
    await start([toolUse("gate"), both, fauxAssistantMessage("after")], [first.extension, second.extension]);
    setSteer(false);
    await tw!.client.submit(tw!.home, "go", { whenBusy: "reject" });
    await first.started();
    let raised!: () => void;
    const later = new Promise<void>((r) => (raised = r));
    const real = ThreadRuntime.prototype.hasRequest;
    let lookedTwice!: () => void;
    const secondLook = new Promise<void>((r) => (lookedTwice = r));
    let looks = 0;
    vi.spyOn(ThreadRuntime.prototype, "hasRequest").mockImplementation(async function (this: ThreadRuntime, id: string) {
      const look = ++looks;
      const seen = await real.call(this, id);
      if (look === 1) await Promise.race([secondLook, new Promise((r) => setTimeout(r, 200))]);
      else {
        lookedTwice();
        await later;
      }
      return seen;
    });
    const copies = [send("a", "extra"), send("a", "extra")];
    await Promise.race(copies);
    first.release();
    await second.started();
    await vi.waitFor(async () => expect((await thread()).pendingCards).toHaveLength(1));
    raised();
    expect(await Promise.all(copies)).toEqual([accepted, accepted]);
    expect((await thread()).pendingCards).toHaveLength(1);
    second.release();
    await settled(3);
  });

  it("is taken once across a wolfd restart", async () => {
    const root = tmp();
    await start([fauxAssistantMessage("pong")], [], { root });
    await send("a", "ping");
    await settled(1);
    await tw!.stop();
    await start([fauxAssistantMessage("again")], [], { root });
    expect(await send("a", "ping")).toEqual(accepted);
    expect(await userTexts()).toEqual(["ping"]);
    expect(tw!.scripted.faux.state.callCount).toBe(0);
  });

  it("arrives whole at the largest size, multi-byte characters included", async () => {
    await start([fauxAssistantMessage("pong")]);
    const text = "é漢😀".repeat(8000); // 32,000 UTF-16 units, 72,000 bytes
    expect(await send("a", text)).toEqual(accepted);
    await settled(1);
    expect(await userTexts()).toEqual([text]);
  });

  it("is refused when the body can never be taken", async () => {
    await start([]);
    expect(await send("a", "x".repeat(32_001))).toEqual({ outcome: "refused" });
    expect(await send("a", "ping", { wolf: "other" })).toEqual({ outcome: "refused" });
    expect(await userTexts()).toEqual([]);
  });

  it("is unavailable when the engine fails, taken on a later try, and never logged", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const)
      vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    await start([fauxAssistantMessage("pong")], [], { log: (l) => void lines.push(l) });
    // Fault injection: a real engine failure cannot be provoked, and its message may quote the input.
    vi.spyOn(ThreadRuntime.prototype, "hasRequest").mockRejectedValueOnce(new Error("no room for sekret-words"));
    expect(await send("a", "sekret-words")).toEqual({ outcome: "unavailable" });
    expect(await send("a", "sekret-words")).toEqual(accepted);
    await settled(1);
    expect(await userTexts()).toEqual(["sekret-words"]);
    expect(lines.join("\n")).toContain("a sent message was not taken");
    expect(lines.join("\n")).not.toContain("sekret-words");
  });
});
