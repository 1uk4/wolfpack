import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CompactionTask, defineExtension, hook } from "@earendil-works/pi-durable";
import { aggregate, readLedger, type UsageEvent } from "@wolfpack/usage";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFocusStore } from "../adapters/focus-store.js";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf, type TestWolfOptions } from "../testing/test-wolf.js";

let tw: TestWolf | undefined;
const roots: string[] = [];
let work: Server | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  work?.closeAllConnections();
  work?.close();
  work = undefined;
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const PRICES = { version: "t", models: { "scripted-1": { input: 1e6, output: 1e6, cacheRead: 0, cacheWrite: 0 } } };

async function workApi(): Promise<Record<string, string>> {
  work = createServer((_req, res) =>
    res
      .setHeader("content-type", "application/json")
      .end(
        JSON.stringify({ item: { id: "work-wolfpack-loop0001", title: "Loop", kind: "task", stage: "ready", domain: "wolfpack" }, body: "## Prompt\nlook" }),
      ),
  );
  await new Promise<void>((r) => work!.listen(0, r));
  return { WORK_ENDPOINT: `http://127.0.0.1:${(work.address() as { port: number }).port}`, WORK_TOKEN: "t" };
}

const isSummaryCall = (context: unknown) => JSON.stringify(context).includes("context summarization assistant");
const answers = (summary: FauxResponseStep, reply: FauxResponseStep = fauxAssistantMessage("ok")): FauxResponseStep[] =>
  Array.from({ length: 20 }, () => (context, options, state, model) => {
    const step = isSummaryCall(context) ? summary : reply;
    return typeof step === "function" ? step(context, options, state, model) : step;
  });

async function boot(opts: Partial<TestWolfOptions> & { script: FauxResponseStep[] }) {
  tw = await startTestWolf({ usagePriceOverride: PRICES, usageIngestDebounceMs: 10, yaml: "compaction:\n  keepRecentTokens: 1\n", ...opts });
  return tw;
}

const ledger = () => readLedger(join(tw!.wolf.config.den, "usage-ledger"));
const summaries = () => ledger().filter((e) => e.use === "compaction");
const chat = () => ledger().filter((e) => e.source === "durable");
const rows = (count: number) =>
  vi.waitFor(
    () => {
      expect(summaries()).toHaveLength(count);
      return summaries();
    },
    { timeout: 10_000 },
  );

async function say(thread: string, text: string) {
  await tw!.client.submit(thread, text, { whenBusy: "reject" });
  for await (const _ of tw!.client.watchTurn(thread));
}
const compact = async (conversationId: string) => (await (await tw!.wolf.engine.conversations.get(conversationId))!.compact()).done;
const bind = (itemId: string) => createFocusStore(tw!.wolf.config.den).set(tw!.home, { workspace: "demo", itemId, since: new Date().toISOString() });
const priced = (e: UsageEvent) => expect(e).toMatchObject({ model: "scripted-1", provider: "scripted", source: "engine", costUsd: e.input + e.output });

describe("usage of compaction summary calls", () => {
  it("counts a button compaction of an idle thread once, stamped as of now, also after a restart", async () => {
    const root = mkdtempSync(join(tmpdir(), "usage-compaction-"));
    roots.push(root);
    await boot({ root, script: answers(fauxAssistantMessage("SUMMARY-TEXT")) });
    await say(tw!.home, "ping");
    await say(tw!.home, "and again");
    await vi.waitFor(() => expect(chat()).toHaveLength(2));
    bind("work-wolfpack-AAAAAAA");
    await tw!.client.v1.threads.compact({ path: { id: tw!.home }, body: {} });
    const [row] = await rows(1);
    priced(row!);
    expect(row).toMatchObject({ thread: tw!.home, item: "work-wolfpack-AAAAAAA", output: 3 });
    expect(row!.input).toBeGreaterThan(0);
    expect(row!.machine).toBe(chat()[0]!.machine);
    expect(row!.workspace).toBe(chat()[0]!.workspace);

    const cost = await tw!.client.v1.threads.cost({ path: { id: tw!.home } });
    const all = [...chat(), row!];
    expect(cost.calls).toBe(3);
    expect(cost.usd).toBe(all.reduce((sum, e) => sum + e.costUsd!, 0));
    expect(aggregate(ledger(), "use").total.calls).toBe(3);

    await tw!.stop();
    await boot({ root, script: answers(fauxAssistantMessage("unused")) });
    await say(tw!.home, "after the restart");
    await vi.waitFor(() => expect(chat()).toHaveLength(3));
    expect(summaries()).toHaveLength(1);
  }, 30_000);

  it("counts an automatic compaction beside the turn's own rows, which stay one per call", async () => {
    await boot({ script: answers(fauxAssistantMessage("SUMMARY-TEXT")), yaml: "compaction:\n  startAt: 40000\n  keepRecentTokens: 1\n" });
    await say(tw!.home, "x".repeat(100_000));
    await say(tw!.home, "y".repeat(100_000));
    const [row] = await rows(1);
    priced(row!);
    expect(row!.thread).toBe(tw!.home);
    await vi.waitFor(() => expect(chat()).toHaveLength(2));
    expect(chat().map((e) => [e.use, e.thread])).toEqual([
      ["main", tw!.home],
      ["main", tw!.home],
    ]);
  }, 30_000);

  it("counts a failed attempt that carries usage and its retry", async () => {
    let attempts = 0;
    const summary: FauxResponseStep = () =>
      ++attempts === 1 ? fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded_error" }) : fauxAssistantMessage("SUMMARY-TEXT");
    await boot({ script: answers(summary) });
    await say(tw!.home, "ping");
    await say(tw!.home, "and again");
    await tw!.client.v1.threads.compact({ path: { id: tw!.home }, body: {} });
    const both = await rows(2);
    both.forEach(priced);
    expect(both.map((e) => [e.thread, e.output])).toEqual([
      [tw!.home, 0],
      [tw!.home, 3],
    ]);
  }, 30_000);

  it("gives two threads compacting at once their own rows", async () => {
    let waiting = 0;
    let release!: () => void;
    const both = new Promise<void>((r) => (release = r));
    const summary: FauxResponseStep = async (context) => {
      if (++waiting === 2) release();
      await both;
      return fauxAssistantMessage(JSON.stringify(context).includes("FEATURE-MARK") ? "F".repeat(40) : "HOME");
    };
    await boot({ script: answers(summary) });
    const feature = await tw!.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    for (const text of ["one", "two"]) {
      await say(tw!.home, text);
      await say(feature.id, `FEATURE-MARK ${text}`);
    }
    await tw!.client.v1.threads.compact({ path: { id: tw!.home }, body: {} });
    await tw!.client.v1.threads.compact({ path: { id: feature.id }, body: {} });
    const found = await rows(2);
    expect(Object.fromEntries(found.map((e) => [e.thread, e.output]))).toEqual({ [tw!.home]: 1, [feature.id]: 10 });
  }, 30_000);

  it("attributes a subagent's and a loop run's summary calls like their ordinary rows", async () => {
    let spawned = false;
    const reply: FauxResponseStep = (context) => {
      if (JSON.stringify(context.messages.at(-1)).includes("SPAWN-NOW") && !spawned) {
        spawned = true;
        return fauxAssistantMessage(fauxToolCall("subagent", { agent: "worker", task: "CHILD-TASK", cwd: join(tw!.root, "work") }), { stopReason: "toolUse" });
      }
      return fauxAssistantMessage("ok");
    };
    await boot({ script: answers(fauxAssistantMessage("SUMMARY-TEXT"), reply), env: await workApi() });
    bind("work-wolfpack-AAAAAAA");
    await say(tw!.home, "SPAWN-NOW");
    const child = await vi.waitFor(() => {
      const row = chat().find((e) => e.use.startsWith("subagent:"));
      expect(row).toBeDefined();
      return row!;
    });
    const childId = child.session!.slice("conv-".length);
    await (await tw!.wolf.engine.conversations.get(childId))!.submit({ input: "more", whenBusy: "followUp" });
    await vi.waitFor(() => expect(chat().filter((e) => e.session === child.session).length).toBeGreaterThan(1));
    await compact(childId);
    const [ofChild] = await rows(1);
    const { session, thread, item, workspace, machine } = child;
    expect([ofChild!.session, ofChild!.thread, ofChild!.item, ofChild!.workspace, ofChild!.machine]).toEqual([session, thread, item, workspace, machine]);
    expect(item).toBe("work-wolfpack-AAAAAAA");

    const run = await fetch(`${tw!.url}/v1/wolves/testwolf/loops/run`, {
      method: "POST",
      body: JSON.stringify({ workId: "work-wolfpack-loop0001", runId: "r1", whenBusy: "parallel" }),
    });
    const started = (await run.json()) as { threadId: string };
    expect(started).toMatchObject({ threadId: expect.any(String) });
    const loop = started.threadId;
    const ofLoop = () => chat().filter((e) => e.thread === loop);
    await vi.waitFor(() => expect(ofLoop().length).toBeGreaterThan(0), { timeout: 10_000 });
    await say(loop, "again");
    await vi.waitFor(() => expect(ofLoop().length).toBeGreaterThan(1), { timeout: 10_000 });
    await compact(ofLoop()[0]!.session!.slice("conv-".length));
    const found = await rows(2);
    const row = found.find((e) => e.thread === loop)!;
    expect([row.item, row.workspace, row.machine]).toEqual([ofLoop()[0]!.item, ofLoop()[0]!.workspace, ofLoop()[0]!.machine]);
  }, 60_000);

  it("adds no row for a summary a beforeCompact hook supplies", async () => {
    const own = defineExtension({ name: "test-own-summary", hooks: [hook(CompactionTask, { beforeCompact: () => ({ summary: "MINE" }) })] });
    await boot({ script: answers(fauxAssistantMessage("unused")), hooks: { extensions: [own] } });
    await say(tw!.home, "ping");
    await say(tw!.home, "and again");
    await compact(tw!.wolf.conversation.id);
    expect((await tw!.client.v1.threads.context({ path: { id: tw!.home } })).compactions.count).toBe(1);
    await say(tw!.home, "after");
    await vi.waitFor(() => expect(chat()).toHaveLength(3));
    expect(summaries()).toEqual([]);
  }, 30_000);
});
