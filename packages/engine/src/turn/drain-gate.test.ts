import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openWolfEngine, type DrainStatus, type WolfEngine } from "./index.js";

let dir: string;
let engine: WolfEngine;
let ran: string[];
let finish: () => void;
let finishing: Promise<void>;
let releases: Array<() => void>;

const tool = (name: string, execute: () => Promise<string>) =>
  defineTool({
    name,
    description: name,
    parameters: Type.Object({}),
    execute: async (_args, _api, context) => {
      ran.push(name);
      const text = await Promise.race([
        execute(),
        new Promise<never>((_, reject) => context.abortSignal?.addEventListener("abort", () => reject(new Error("aborted")))),
      ]);
      return { output: [{ type: "text" as const, text }] };
    },
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wolf-drain-"));
  ran = [];
  releases = [];
  finishing = new Promise((r) => (finish = r));
});
afterEach(async () => {
  vi.useRealTimers();
  finish();
  releases.forEach((release) => release());
  await engine.close();
  rmSync(dir, { recursive: true, force: true });
});

async function open(script: FauxResponseStep[]) {
  const faux = fauxProvider({ provider: "scripted", api: "scripted", models: [{ id: "m" }], tokensPerSecond: undefined });
  faux.setResponses(script);
  const models = createModels();
  models.setProvider(faux.provider);
  engine = await openWolfEngine(join(dir, "session.sqlite"), {
    models,
    cwd: dir,
    compaction: { keepRecentTokens: 1 },
    extensions: [
      defineExtension({
        name: "test-tools",
        tools: [
          tool("quick", async () => "ok"),
          tool("slow", () => finishing.then(() => "ok")),
          tool("broken", () => Promise.reject(new Error("timed out after 1s"))),
        ],
      }),
    ],
  });
  const conversation = await engine.conversations.root({ model: { provider: "scripted", modelId: "m" }, tools: ["quick", "slow", "broken"] });
  engine.resume();
  return { conversation, faux, go: () => conversation.submit({ input: "GO", whenBusy: "reject" }) };
}

const calls = (name: string) => [fauxAssistantMessage([fauxToolCall(name, {})], { stopReason: "toolUse" }), fauxAssistantMessage("DONE")];
const drain = (over: Partial<Parameters<WolfEngine["drain"]["start"]>[0]> = {}) => engine.drain.start({ id: "d1", hold: "all", leaseSeconds: 60, ...over });
const status = () => engine.drain.status() as Extract<DrainStatus, { draining: true }>;
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 5_000, interval: 10 });
const held = (n: number) => eventually(() => expect(status().held).toBe(n));

describe("drain gate", () => {
  it("marks a held request for the debug recorder only once it is released", async () => {
    let marks = 0;
    const mark = () => void marks++;
    subscribe("wolfpack:wolf.model", mark);
    try {
      const { go } = await open([fauxAssistantMessage("DONE")]);
      drain();
      await go();
      await held(1);
      expect(marks).toBe(0);
      engine.drain.cancel("d1");
      await eventually(() => expect(marks).toBe(1));
    } finally {
      unsubscribe("wolfpack:wolf.model", mark);
    }
  });

  it("holds a model call under `all` until cancelled, then reports no drain", async () => {
    const { faux, go } = await open([fauxAssistantMessage("DONE")]);
    drain();
    await go();
    await held(1);
    expect(faux.state.callCount).toBe(0);
    expect(engine.drain.cancel("other")).toBe(false);
    expect(engine.drain.cancel("d1")).toBe(true);
    await eventually(() => expect(faux.state.callCount).toBe(1));
    expect(engine.drain.status()).toEqual({ draining: false });
  });

  it("holds nothing under `loops`, and lowering `all` to `loops` releases what was held", async () => {
    const { faux, go } = await open(calls("slow"));
    drain({ hold: "loops" });
    await go();
    await eventually(() => expect(status().waiting).toMatchObject([{ kind: "tool", what: "slow" }]));
    expect(status()).toMatchObject({ state: "waiting", held: 0 });
    drain();
    finish();
    await held(1);
    expect(status()).toMatchObject({ state: "drained", waiting: [] });
    drain({ hold: "loops" });
    await eventually(() => expect(faux.state.callCount).toBe(2));
  });

  it("releases held calls when the lease runs out, and a repeat of the request renews it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
    const { faux, go } = await open([fauxAssistantMessage("DONE")]);
    drain({ leaseSeconds: 10 });
    await go();
    await held(1);
    await vi.advanceTimersByTimeAsync(8_000);
    drain({ leaseSeconds: 10 });
    await vi.advanceTimersByTimeAsync(8_000);
    expect(status().held).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(engine.drain.status()).toEqual({ draining: false });
    await eventually(() => expect(faux.state.callCount).toBe(1));
  });

  it("keeps the first deadline when a new id takes over, and past it is timed out but still holding", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: false, now: 1_000_000 });
    await open([]);
    engine.drain.start({ id: "d1", hold: "loops", leaseSeconds: 900, limitSeconds: 60 });
    vi.setSystemTime(1_030_000);
    expect(engine.drain.start({ id: "d2", hold: "loops", leaseSeconds: 900, limitSeconds: 600 })).toMatchObject({
      id: "d2",
      deadline: 1_060_000,
      state: "waiting",
    });
    expect(engine.drain.cancel("d1")).toBe(false);
    vi.setSystemTime(1_061_000);
    expect(status()).toMatchObject({ hold: "loops", state: "timed-out" });
  });

  it("lets an exempt conversation's calls pass and still lists them", async () => {
    const { conversation, faux, go } = await open(calls("slow"));
    engine.drain.setExempt((id) => id === conversation.id);
    drain();
    await go();
    await eventually(() => expect(status().waiting).toEqual([{ kind: "tool", what: "slow", callId: expect.any(String), conversationId: conversation.id }]));
    expect(faux.state.callCount).toBe(1);
  });

  const holdStore = async () => {
    let release!: () => void;
    const blocked = new Promise<void>((r) => (release = r));
    let taken!: () => void;
    const holding = new Promise<void>((r) => (taken = r));
    const committed = engine.harness.commit(async () => {
      taken();
      await blocked;
    }, BACKGROUND_CONTEXT);
    await holding;
    releases.push(release);
    return () => (release(), committed);
  };
  const settle = () => new Promise((r) => setTimeout(r, 200));

  it("keeps a finished tool call waiting until its result is committed", async () => {
    const { go } = await open(calls("slow"));
    drain({ hold: "loops" });
    await go();
    await eventually(() => expect(ran).toEqual(["slow"]));
    drain();
    const release = await holdStore();
    finish();
    await settle();
    expect(status()).toMatchObject({ state: "waiting", waiting: [{ what: "slow" }] });
    await release();
    await eventually(() => expect(status().state).toBe("drained"));
  });

  it("keeps an answered model call waiting until its answer is committed", async () => {
    let release: (() => Promise<void>) | undefined;
    const { faux, go } = await open([
      async () => {
        release = await holdStore();
        return fauxAssistantMessage("DONE");
      },
    ]);
    drain({ hold: "loops" });
    await go();
    await eventually(() => expect(release).toBeDefined());
    drain();
    await settle();
    expect(faux.state.callCount).toBe(1);
    expect(status()).toMatchObject({ state: "waiting", waiting: [{ kind: "model" }] });
    await release!();
    await eventually(() => expect(status().state).toBe("drained"));
  });

  it("counts a compaction already summarizing as a waiting model call", async () => {
    let answer!: () => void;
    const answering = new Promise<void>((r) => releases.push((answer = r)));
    const { conversation, faux, go } = await open([
      fauxAssistantMessage("ONE"),
      fauxAssistantMessage("TWO"),
      () => answering.then(() => fauxAssistantMessage("SUMMARY")),
    ]);
    drain({ hold: "loops" });
    for (const count of [1, 2]) {
      await go();
      await eventually(() => expect(faux.state.callCount).toBe(count));
      await eventually(() => expect(status().waiting).toEqual([]));
    }
    const { done } = await conversation.compact();
    await eventually(() => expect(faux.state.callCount).toBe(3));
    drain();
    expect(status()).toMatchObject({ state: "waiting", waiting: [{ kind: "model" }] });
    answer();
    await done;
    await eventually(() => expect(status().state).toBe("drained"));
  });

  it("dates a held conversation as of now, and afterwards as of its release", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
    const { conversation, faux, go } = await open([fauxAssistantMessage("DONE")]);
    expect(conversation.heldAt?.()).toBeUndefined();
    drain({ leaseSeconds: 900 });
    await go();
    await held(1);
    vi.setSystemTime(1_200_000);
    expect(conversation.heldAt?.()).toBe(1_200_000);
    engine.drain.cancel();
    await eventually(() => expect(faux.state.callCount).toBe(1));
    vi.setSystemTime(1_500_000);
    expect(conversation.heldAt?.()).toBeGreaterThanOrEqual(1_200_000);
    expect(conversation.heldAt?.()).toBeLessThan(1_300_000);
  });

  it("drops a call that threw", async () => {
    const { faux, go } = await open(calls("broken"));
    drain({ hold: "loops" });
    await go();
    await eventually(() => expect(faux.state.callCount).toBe(2));
    await eventually(() => expect(status().waiting).toEqual([]));
  });

  it("drops a call that was aborted", async () => {
    const { conversation, go } = await open(calls("slow"));
    drain({ hold: "loops" });
    await go();
    await eventually(() => expect(status().waiting).toHaveLength(1));
    await conversation.abort();
    await eventually(() => expect(status().waiting).toEqual([]));
  });

  it("drops a model call whose provider threw", async () => {
    const { faux, go } = await open([
      () => {
        throw new Error("network");
      },
    ]);
    drain({ hold: "loops" });
    await go();
    await eventually(() => expect(faux.state.callCount).toBe(1));
    await eventually(() => expect(status().waiting).toEqual([]));
  });

  it("stops a turn held at a tool call without running the tool or recording it as cut", async () => {
    const { conversation, faux, go } = await open(calls("quick"));
    let first = true;
    engine.drain.setExempt(() => {
      const pass = first;
      first = false;
      return pass;
    });
    drain();
    await go();
    await held(1);
    await conversation.abort({ stop: true });
    expect(ran).toEqual([]);
    expect(faux.state.callCount).toBe(1);
    expect(status()).toMatchObject({ held: 0, state: "drained" });
  });

  it("holds a new compaction until the drain ends", async () => {
    const { conversation, faux, go } = await open([fauxAssistantMessage("ONE"), fauxAssistantMessage("TWO"), fauxAssistantMessage("SUMMARY")]);
    drain({ hold: "loops" });
    for (const count of [1, 2]) {
      await go();
      await eventually(() => expect(faux.state.callCount).toBe(count));
      await eventually(() => expect(status().waiting).toEqual([]));
    }
    drain();
    const { done } = await conversation.compact();
    await held(1);
    expect(faux.state.callCount).toBe(2);
    engine.drain.cancel();
    expect(await done).toEqual({ status: "ok" });
    expect(faux.state.callCount).toBe(3);
  });
});
