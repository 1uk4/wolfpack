/**
 * Full-transcript observer, driven through a real sandboxed durable wolf (startTestWolf: real sqlite + pi-durable,
 * /v1 over HTTP, scripted model). The memory Engine is the stubbed `engine.call` seam; forks and task-owned
 * conversations are created through the opened Harness (engine.harness), because /v1 only drives the home thread.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createFocusStore } from "@wolfpack/memory";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Engine } from "@wolfpack/engine";
import { ENGINE_STEPS, takeSnapshot } from "@wolfpack/engine";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { ENGINE_CONTEXT as ctx } from "@wolfpack/engine/turn";
import { conversationReaderFor } from "@wolfpack/engine/turn/conversation-reader.js";
import { fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "../../packages/wolfd/src/wolfd/testing/scripted-model.js";
import { Park, parkExtension, startTestWolf, type TestWolf } from "../../packages/wolfd/src/wolfd/testing/test-wolf.js";
import createMemoryExtension from "./unified.js";

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), `obs-${p}-`));
  dirs.push(d);
  return d;
};
let tw: TestWolf | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
});

/** Pads a marker into a sentence long enough to pass the observer's minimum text length. */
const say = (marker: string) => `${marker}: we decided to cache the session lookups for five minutes because the profile endpoint was the hot path.`;
const reply = (marker: string) => fauxAssistantMessage(say(marker));
const toolTurn = (callMarker: string): FauxResponseStep =>
  fauxAssistantMessage([fauxText(say(callMarker)), fauxToolCall("write", { path: "out.txt", content: "TOOLFILE" })], { stopReason: "toolUse" });

/** Engine stub: every classify call is recorded (its prompt) and yields one distinct observation. */
function stubEngine(opts: { failClassifyCall?: number; general?: boolean } = {}) {
  const prompts: string[] = [];
  const steps: string[] = [];
  let classifyCalls = 0;
  const engine = {
    call: async (step: string, schema: { parse: (v: unknown) => unknown }, args: { prompt: string }) => {
      steps.push(step);
      if (step === "classify") {
        if (opts.failClassifyCall === ++classifyCalls) throw new Error("boom");
        prompts.push(args.prompt);
        return schema.parse({
          observations: [
            {
              timestamp: `2026-10-25 10:${String(prompts.length).padStart(2, "0")}`,
              content: `Observation number ${prompts.length} about caching`,
              ...(opts.general ? { general: true } : {}),
            },
          ],
        });
      }
      if (step === "consolidate") {
        return schema.parse({
          actions: [
            {
              sessionTopicId: "x",
              action: "create",
              reasoning: "new",
              result: { id: "caching", title: "Caching", summary: "Session lookups are cached", body: "Cache session lookups for five minutes." },
            },
          ],
        });
      }
      if (step === "distill") {
        return schema.parse({
          contributions: [{ slug: "main", title: "Caching", summary: "Session lookups are cached", body: "## Details\nCache session lookups." }],
        });
      }
      throw new Error(`unexpected step ${step}`);
    },
  } as unknown as Engine;
  return { engine, prompts, steps, text: () => prompts.join("\n=====\n") };
}

async function devRoot(): Promise<string> {
  const live = tmp("live");
  const work = join(live, "work");
  mkdirSync(join(work, "ledger"), { recursive: true }); // an empty live ledger
  mkdirSync(join(live, "ops"), { recursive: true });
  mkdirSync(join(live, "den"), { recursive: true });
  const dev = join(tmp("dev"), "snap");
  takeSnapshot({ source: { workDir: work, workBaseDir: join(work, "base"), opsDir: join(live, "ops"), denDir: join(live, "den") }, devRoot: dev });
  return dev;
}

/** The test wolf's models.json with every tier on the anthropic provider (the app's real case), so a missing key matters. */
function anthropicTable(file: string) {
  const t = JSON.parse(readFileSync(file, "utf8"));
  for (const k of Object.keys(t.tiers)) t.tiers[k] = { ...t.tiers[k], provider: "anthropic" };
  for (const s of ENGINE_STEPS) t.steps[s] = { tier: "fast" }; // the test wolf's file has none; the engine reads one per step
  return t;
}

function startObserverWolf(opts: { dev: string; script: FauxResponseStep[]; engine?: Engine; anthropicTable?: boolean; memoryYaml?: string }) {
  return startTestWolf({
    script: opts.script,
    yaml: `sandbox:\n  root: ${opts.dev}\n${opts.memoryYaml ?? ""}`,
    hooks: {
      extensions: ({ config, den, env }) => [
        parkExtension,
        adaptToDurable(
          createMemoryExtension(
            // config.memory is the wolf.yaml memory block as the loader normalizes it (incl. consolidation).
            { ...config.memory, ...(opts.engine ? { engine: opts.engine } : {}) },
            {
              wolfDen: den,
              wolfName: "testwolf",
              domains: ["wolfpack"],
              wolfConfig: { sandbox: config.sandbox },
              env,
              ...(opts.anthropicTable ? { modelTable: anthropicTable(env.WOLFPACK_MODELS_FILE!) } : {}),
            },
          ),
          { wolfDen: den, wolfName: "testwolf" },
        ),
      ],
    },
  });
}

async function waitFor(cond: () => boolean | Promise<boolean>, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}
/** Positive signal: the conversation's watermark has caught up with its newest committed entry (observation done). */
async function observed(t: TestWolf, cid = 1): Promise<void> {
  const den = t.wolf.config.den;
  const reader = conversationReaderFor(den)!;
  await waitFor(async () => {
    const msgs = await reader.messagesSince(cid, 0);
    if (!msgs.length || !existsSync(watermarkFile(den, cid))) return false;
    return JSON.parse(readFileSync(watermarkFile(den, cid), "utf8")).lastEntryId >= msgs[msgs.length - 1].entryId;
  });
}
/** Negative case only (nothing to wait for): a short quiet period. */
const quiet = () => new Promise((r) => setTimeout(r, 300));
const count = (hay: string, needle: string) => hay.split(needle).length - 1;
const watermarkFile = (den: string, cid: number) => join(den, ".memory", "watermarks", `${cid}.json`);

/** Harness-level helpers for conversations /v1 can't create. */
async function harnessOf(t: TestWolf) {
  const h = t.wolf.engine.harness;
  const root = (await h.conversation(1 as never, ctx))!;
  const newest = async () => (await root.entries({ order: "descending" }, 1, undefined, ctx)).items[0];
  const agent = { model: { provider: t.scripted.provider, modelId: t.scripted.modelId }, tools: [] as never[] };
  return { h, root, newest, agent };
}
async function runOn(conv: { submit: Function; waitForIdle: Function }, text: string) {
  await conv.submit({ type: "input", content: text, whenBusy: "reject" }, ctx);
  await conv.waitForIdle(ctx);
}

describe("full-transcript observer", { timeout: 20_000 }, () => {
  it("with no Anthropic key, turns pass without model calls or an error per turn: one log line, and the watermark stays so a key added later catches up (work-wolfpack-71LeXut)", async () => {
    const dev = await devRoot();
    const lines: string[] = [];
    // The SDK reads process.env itself when no key is passed, so the real env must hold none (restored after).
    const saved = { key: process.env.ANTHROPIC_API_KEY, tok: process.env.ANTHROPIC_AUTH_TOKEN, mac: process.env.WOLFPACK_SINGLE_MAC };
    process.env.ANTHROPIC_API_KEY = "";
    process.env.ANTHROPIC_AUTH_TOKEN = "";
    delete process.env.WOLFPACK_SINGLE_MAC;
    const spies = (["log", "warn", "error"] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void lines.push(a.join(" "))));
    const restore = () => {
      for (const s of spies) s.mockRestore();
      for (const [k, v] of [
        ["ANTHROPIC_API_KEY", saved.key],
        ["ANTHROPIC_AUTH_TOKEN", saved.tok],
        ["WOLFPACK_SINGLE_MAC", saved.mac],
      ] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };
    try {
      tw = await startObserverWolf({ dev, anthropicTable: true, script: [reply("A_ONE"), reply("A_TWO"), reply("A_THREE")] }); // no stub engine, no ANTHROPIC_API_KEY in env
      for (const m of ["USER_ONE", "USER_TWO", "USER_THREE"]) {
        await tw.submit(say(m));
        await quiet();
      }
      const den = tw.wolf.config.den;
      const newest = (await conversationReaderFor(den)!.messagesSince(1, 0)).at(-1)!.entryId;
      const mark = existsSync(watermarkFile(den, 1)) ? JSON.parse(readFileSync(watermarkFile(den, 1), "utf8")).lastEntryId : 0;
      restore();
      expect(tw.afterResponse).toHaveLength(3);
      expect(lines.filter((l) => /API key/i.test(l))).toEqual(["[memory] No Anthropic API key: not observing until one is added."]);
      expect(lines.filter((l) => /observation error/i.test(l))).toEqual([]);
      expect(mark).toBeLessThan(newest); // nothing was observed, so a key added later catches up
    } finally {
      restore();
    }
  });

  it("(a) a tool round observes user, assistant and tool result, each exactly once", async () => {
    const dev = await devRoot();
    const stub = stubEngine();
    tw = await startObserverWolf({ dev, engine: stub.engine, script: [toolTurn("ASSISTANT_CALL"), reply("ASSISTANT_FINAL")] });
    await tw.submit(say("USER_ONE"));
    await observed(tw);

    expect(tw.afterResponse).toHaveLength(2); // a tool round fires afterResponse twice
    const all = stub.text();
    for (const marker of ["USER_ONE", "ASSISTANT_CALL", "ASSISTANT_FINAL"]) expect(count(all, marker)).toBe(1);
    expect(count(all, "[Tool call: write(")).toBe(1);
    expect(count(all, "[Tool result:")).toBe(1);
    expect(all).toContain("[user]");
    // the unbound observations went to the pool
    const pool = readFileSync(join(dev, "den/.memory/pool/observations.jsonl"), "utf8");
    expect(pool.trim().split("\n")).toHaveLength(stub.prompts.length);
    // each line names the thread (conversation) it was observed in; the promote pass groups topics by it
    for (const line of pool.trim().split("\n")) expect(JSON.parse(line).thread).toBe("1");
  });

  it("an observation records the focus stamped on its messages, not the focus when the observer runs; unfocused talk records none", async () => {
    const dev = await devRoot();
    const stub = stubEngine();
    const inner = stub.engine.call.bind(stub.engine);
    let den = "";
    // The user switches focus to B while the observer is classifying (after the messages were stamped under A).
    const engine = {
      ...stub.engine,
      call: async (step: string, schema: never, args: never) => {
        if (step === "classify") createFocusStore(den).setForConversation(1, { itemId: "work-w-BBBBBBB", workspace: "wolfpack", since: "now" });
        return (inner as Function)(step, schema, args);
      },
    } as unknown as Engine;
    tw = await startObserverWolf({ dev, engine, script: [reply("A_ONE"), reply("A_TWO")] });
    den = tw.wolf.config.den;
    const poolFile = join(dev, "den/.memory/pool/observations.jsonl");
    createFocusStore(den).setForConversation(1, { itemId: "work-w-AAAAAAA", workspace: "wolfpack", since: "now", featureId: "work-w-FFFFFFF" });
    await tw.submit(say("USER_ONE"));
    await observed(tw);
    const first = readFileSync(poolFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(first[0].focus).toEqual({ workspace: "wolfpack", itemId: "work-w-AAAAAAA", featureId: "work-w-FFFFFFF" });
    // Now focus B is current: the next turn is stamped B.
    await tw.submit(say("USER_TWO"));
    await waitFor(() => readFileSync(poolFile, "utf8").trim().split("\n").length >= 2);
    const second = readFileSync(poolFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(second[1].focus).toEqual({ workspace: "wolfpack", itemId: "work-w-BBBBBBB" });
  });

  it("unfocused talk records no focus on its observation", async () => {
    const dev = await devRoot();
    tw = await startObserverWolf({ dev, engine: stubEngine().engine, script: [reply("A_ONE")] });
    createFocusStore(tw.wolf.config.den).setForConversation(1, null); // the test wolf's home starts focused on a workspace
    await tw.submit(say("USER_ONE"));
    await observed(tw);
    const line = JSON.parse(readFileSync(join(dev, "den/.memory/pool/observations.jsonl"), "utf8").trim().split("\n")[0]);
    expect(line.focus).toBeUndefined();
  });

  it("a general observation in a bound main session keeps the work tag only as origin when generalToDen is on, and is fully tagged when off", async () => {
    const run = async (memoryYaml: string) => {
      const dev = await devRoot();
      tw = await startObserverWolf({ dev, engine: stubEngine({ general: true }).engine, script: [reply("A_ONE")], memoryYaml });
      createFocusStore(tw.wolf.config.den).setForConversation(1, { itemId: "work-w-T", workspace: "wolfpack", since: "now", featureId: "work-w-F" });
      await tw.submit(say("USER_ONE"));
      await observed(tw);
      const lines = readFileSync(join(dev, "den/.memory/pool/observations.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      await tw.stop();
      tw = undefined;
      return lines[0];
    };
    const on = await run("memory:\n  generalToDen: true\n");
    expect(on.work).toBeUndefined();
    expect(on.origin).toEqual({ work: "work-w-T", feature: "work-w-F" });
    const off = await run("memory:\n  live: false\n");
    expect(off).toMatchObject({ work: "work-w-T", feature: "work-w-F" });
    expect(off.origin).toBeUndefined();
  });

  it("memory.observe: false skips the observer: turns run, the model is never asked to classify, nothing is pooled", async () => {
    const dev = await devRoot();
    const stub = stubEngine();
    tw = await startObserverWolf({ dev, engine: stub.engine, script: [reply("A_ONE")], memoryYaml: "memory:\n  observe: false\n" });
    await tw.submit(say("USER_ONE"));
    await quiet();
    expect(tw.afterResponse).toHaveLength(1);
    expect(stub.steps).toEqual([]);
    expect(existsSync(join(dev, "den/.memory/pool/observations.jsonl"))).toBe(false);
  });

  it("(b) a second turn captures only the new messages", async () => {
    const dev = await devRoot();
    const stub = stubEngine();
    tw = await startObserverWolf({ dev, engine: stub.engine, script: [reply("A_ONE"), reply("A_TWO")] });
    await tw.submit(say("USER_ONE"));
    await observed(tw);
    const firstTurn = stub.prompts.length;

    await tw.submit(say("USER_TWO"));
    await observed(tw);

    const second = stub.prompts.slice(firstTurn).join("\n");
    expect(second).toContain("USER_TWO");
    expect(second).toContain("A_TWO");
    expect(second).not.toContain("USER_ONE");
    expect(second).not.toContain("A_ONE");
    for (const marker of ["USER_ONE", "A_ONE", "USER_TWO", "A_TWO"]) expect(count(stub.text(), marker)).toBe(1);
  });

  it("(c) a fork captures too, but only its own messages after the fork point; (d) a task-owned conversation captures nothing", async () => {
    const dev = await devRoot();
    const stub = stubEngine();
    tw = await startObserverWolf({ dev, engine: stub.engine, script: [reply("A_ROOT"), reply("A_FORK"), reply("A_SUBAGENT")] });
    await tw.submit(say("USER_ROOT"));
    await observed(tw);
    const before = stub.prompts.length;
    const den = join(dev, "den");

    const { h, root, newest, agent } = await harnessOf(tw);
    const fork = await root.fork((await newest()).id, { ownership: { kind: "ownerless" }, agent }, ctx);
    await runOn(fork, say("USER_FORK"));
    await observed(tw, Number(fork.id));

    const reader = conversationReaderFor(den)!;
    expect(await reader.classify(1)).toEqual({ kind: "root" });
    expect(await reader.classify(Number(fork.id))).toMatchObject({ kind: "fork", parentConversationId: 1, lineageRoot: 1 });

    const forkPrompts = stub.prompts.slice(before).join("\n");
    expect(forkPrompts).toContain("USER_FORK");
    expect(forkPrompts).toContain("A_FORK");
    expect(forkPrompts).not.toContain("USER_ROOT");
    expect(forkPrompts).not.toContain("A_ROOT");
    expect(existsSync(watermarkFile(den, Number(fork.id)))).toBe(true);

    // (d) a conversation owned by a task (a subagent) never captures
    const taskId = await h.commit((tx) => tx.createTask(Park, {}, { ownership: { kind: "conversation" }, conversationId: 1 as never }), ctx);
    const sub = await h.createConversation({ ownership: { kind: "task", taskId }, agent }, ctx);
    expect(await reader.classify(Number(sub.id))).toMatchObject({ kind: "task", taskId: Number(taskId) });
    const calls = stub.prompts.length;
    await runOn(sub, say("USER_SUBAGENT"));
    await quiet();
    expect(stub.prompts.length).toBe(calls);
    expect(stub.text()).not.toContain("A_SUBAGENT");
    expect(stub.text()).not.toContain("USER_SUBAGENT");
    expect(existsSync(watermarkFile(den, Number(sub.id)))).toBe(false);
    // a fork of a task-owned conversation is a branch of subagent work: also quiet
    const subEntries = (await sub.entries({ order: "descending" }, 1, undefined, ctx)).items;
    const subFork = await sub.fork(subEntries[0].id, { ownership: { kind: "ownerless" }, agent }, ctx);
    expect(await reader.classify(Number(subFork.id))).toMatchObject({ kind: "task", taskId: Number(taskId) });
  });

  it("(e) the pool crossing memory.consolidation.threshold consolidates into session topics (not the den)", async () => {
    const dev = await devRoot();
    const stub = stubEngine();
    tw = await startObserverWolf({
      dev,
      engine: stub.engine,
      script: [reply("A_ONE")],
      memoryYaml: "memory:\n  consolidation:\n    threshold: 20\n    poolTarget: 1\n",
    });
    expect(tw.wolf.config.memory.consolidation).toMatchObject({ threshold: 20, poolTarget: 1, trigger: "hybrid", interval: "4h" });
    await tw.submit(say("USER_ONE"));
    const topics = join(dev, "den/.memory/sessions/durable");
    await waitFor(() => existsSync(topics) && readdirSync(topics).some((f) => f.endsWith(".md")));
    expect(readFileSync(join(topics, "caching.md"), "utf8")).toContain("Cache session lookups");
    expect(existsSync(join(dev, "den/memory/topics"))).toBe(false);
    expect(stub.steps).toContain("consolidate");
    // the archived observations left the pool (topics are written first, the pool is settled after: wait for it)
    const poolFile = join(dev, "den/.memory/pool/observations.jsonl");
    await waitFor(() => !existsSync(poolFile) || readFileSync(poolFile, "utf8").trim() === "");
    expect(existsSync(poolFile) ? readFileSync(poolFile, "utf8").trim() : "").toBe("");
  });

  it("(e, control) below the threshold nothing consolidates", async () => {
    const dev = await devRoot();
    const stub = stubEngine();
    tw = await startObserverWolf({ dev, engine: stub.engine, script: [reply("A_ONE")] });
    await tw.submit(say("USER_ONE"));
    await observed(tw);
    expect(stub.steps).not.toContain("consolidate");
    expect(existsSync(join(dev, "den/memory/topics"))).toBe(false);
  });

  it("(f) the watermark survives a wolf restart over the same dev root", async () => {
    const dev = await devRoot();
    const stub = stubEngine();
    tw = await startObserverWolf({ dev, engine: stub.engine, script: [reply("A_ONE")] });
    await tw.submit(say("USER_ONE"));
    await observed(tw);
    const wm = JSON.parse(readFileSync(watermarkFile(join(dev, "den"), 1), "utf8"));
    expect(wm.lastEntryId).toBeGreaterThan(0);
    await tw.stop();
    tw = undefined;

    const stub2 = stubEngine();
    tw = await startObserverWolf({ dev, engine: stub2.engine, script: [reply("A_TWO")] });
    await tw.submit(say("USER_TWO"));
    await observed(tw);
    expect(stub2.text()).toContain("USER_TWO");
    expect(stub2.text()).not.toContain("USER_ONE");
    expect(stub2.text()).not.toContain("A_ONE");
  });

  it("(g) a conversation with prior history and no watermark observes only the newest turn", async () => {
    const dev = await devRoot();
    const stub = stubEngine();
    // First run with memory inert (no sandbox memory): produce history, then start memory over the same root.
    const inert = await startTestWolf({ script: [reply("A_OLD")], yaml: `sandbox:\n  root: ${dev}\n` });
    await inert.submit(say("USER_OLD"));
    await inert.stop();

    tw = await startObserverWolf({ dev, engine: stub.engine, script: [reply("A_NEW")] });
    await tw.submit(say("USER_NEW"));
    await observed(tw);
    expect(stub.text()).toContain("USER_NEW");
    expect(stub.text()).toContain("A_NEW");
    expect(stub.text()).not.toContain("USER_OLD");
    expect(stub.text()).not.toContain("A_OLD");
  });

  it("(h) a chunk failure keeps the earlier chunk's watermark: the retry does not duplicate it", async () => {
    const dev = await devRoot();
    const stub = stubEngine({ failClassifyCall: 2 });
    const big = "BIGUSER " + "x".repeat(21000); // > one chunk: user message alone, assistant reply is chunk 2
    tw = await startObserverWolf({ dev, engine: stub.engine, script: [reply("A_ONE"), reply("A_TWO")] });
    await tw.submit(big);
    await waitFor(() => stub.prompts.length >= 1);
    await quiet();
    const den = tw.wolf.config.den;
    const wm = JSON.parse(readFileSync(watermarkFile(den, 1), "utf8"));
    expect(count(stub.text(), "BIGUSER")).toBe(1);
    expect(wm.lastEntryId).toBeGreaterThan(0);

    await tw.submit(say("USER_TWO"));
    await observed(tw);
    expect(count(stub.text(), "BIGUSER")).toBe(1); // chunk 1 not re-observed
    expect(count(stub.text(), "A_ONE")).toBe(1); // chunk 2 retried
    expect(count(stub.text(), "A_TWO")).toBe(1);
  });

  it("(i) trigger hybrid: the interval tick consolidates the whole pool (ignoring poolTarget) without promoting, and stops on close", async () => {
    const dev = await devRoot();
    const stub = stubEngine();
    tw = await startTestWolf({
      script: [reply("A_ONE")],
      yaml: `sandbox:\n  root: ${dev}\nmemory:\n  consolidation:\n    threshold: 999999\n    poolTarget: 100000\n`,
      hooks: {
        extensions: ({ config, den, env }) => [
          adaptToDurable(
            createMemoryExtension(
              { ...config.memory, engine: stub.engine, intervalMs: 100 },
              { wolfDen: den, wolfName: "testwolf", domains: ["wolfpack"], wolfConfig: { sandbox: config.sandbox }, env: { ...env, KB_BASE: tmp("kb") } },
            ),
            { wolfDen: den, wolfName: "testwolf" },
          ),
        ],
      },
    });
    await tw.submit(say("USER_ONE"));
    const topics = join(dev, "den/.memory/sessions/durable"); // session topics: the fold target, not the promoted den topics
    await waitFor(() => existsSync(topics) && readdirSync(topics).some((f) => f.endsWith(".md")));
    expect(stub.steps.filter((x) => x === "consolidate")).toHaveLength(1); // below threshold: only the timer ran
    const inbox = join(dev, "ops/inbox/testwolf");
    expect(existsSync(inbox) ? readdirSync(inbox).length : 0).toBe(0); // a tick never promotes every topic
    await tw.stop();
    tw = undefined;
    const n = stub.steps.length;
    await quiet();
    expect(stub.steps.length).toBe(n); // timer cleared with the engine
  });
});
