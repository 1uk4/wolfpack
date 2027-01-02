/**
 * GET /v1/threads/:id/cost (work-wolfpack-nN6Dwwj): per-thread token and cost totals from the usage ledger, on a real wolf.
 * Seam: wolfd's route through the client, with real ledger rows. Catches totals mixed across threads, a total that does not
 * move when the ledger grows, and a missing partial flag; misses the hub relay (hubd-threads-relay.test.ts).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendLedger, type UsageEvent } from "@wolfpack/usage";
import { fauxAssistantMessage } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";

let tw: TestWolf | undefined;
let dir: string | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const row = (id: string, thread: string, input: number, costUsd?: number): UsageEvent => ({
  id,
  ts: new Date().toISOString(),
  wolf: "testwolf",
  source: "engine",
  use: "main",
  provider: "anthropic",
  billing: "api",
  model: "m",
  input,
  output: input * 2,
  cacheRead: input * 3,
  cacheWrite: input * 4,
  costSource: costUsd === undefined ? "unknown" : "computed",
  thread,
  ...(costUsd === undefined ? {} : { costUsd }),
});

describe("thread cost", () => {
  it("totals each thread on its own, and a row appended later moves the total after the next turn", async () => {
    dir = mkdtempSync(join(tmpdir(), "wolf-cost-"));
    tw = await startTestWolf({
      script: [fauxAssistantMessage("ok"), fauxAssistantMessage("ok"), fauxAssistantMessage("ok")],
      usageLedgerDir: dir,
      usageIngest: async () => {},
      usageIngestDebounceMs: 0,
    });
    const other = (await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" })).id;
    appendLedger(dir, [row("e1", "testwolf/home", 10, 0.5), row("e2", "testwolf/home", 5, 0.25), row("e3", other, 100, 9)]);
    const first = await tw.client.v1.threads.cost({ path: { id: tw.home } });
    expect(first).toEqual({
      input: 15,
      output: 30,
      cacheRead: 45,
      cacheWrite: 60,
      calls: 2,
      usd: 0.75,
      apiUsd: 0.75,
      notionalUsd: 0,
      otherUsd: 0,
      partial: false,
      since: first.since,
    });
    expect(typeof first.since).toBe("string");
    const split = await tw.client.v1.threads.costSplit({ path: { id: tw.home } });
    expect(split.own).toMatchObject({ calls: 2, apiUsd: 0.75 });
    expect(split.featureThreads).toMatchObject({ calls: 1, apiUsd: 9 });
    expect((await tw.client.v1.threads.cost({ path: { id: other } })).input).toBe(100);
    // A subscription row lands in notionalUsd, never in apiUsd.
    appendLedger(dir, [{ ...row("e5", other, 1, 2), provider: "acme-llm", billing: "subscription" }]);
    await tw.client.submit(tw.home, "split", { whenBusy: "reject" });
    for await (const _ of tw.client.watchTurn(tw.home));
    await expect.poll(async () => (await tw!.client.v1.threads.cost({ path: { id: other } })).notionalUsd).toBe(2);
    expect((await tw.client.v1.threads.cost({ path: { id: other } })).apiUsd).toBe(9);
    // An unknown provider bills as itself: its spend is the "other" part.
    appendLedger(dir, [{ ...row("e6", other, 1, 3), provider: "mystery", billing: "mystery" }]);
    await tw.client.submit(tw.home, "again", { whenBusy: "reject" });
    for await (const _ of tw.client.watchTurn(tw.home));
    await expect.poll(async () => (await tw!.client.v1.threads.cost({ path: { id: other } })).otherUsd).toBe(3);

    appendLedger(dir, [row("e4", "testwolf/home", 1, 0.1)]);
    await tw.client.submit(tw.home, "go", { whenBusy: "reject" });
    for await (const _ of tw.client.watchTurn(tw.home));
    await expect.poll(async () => (await tw!.client.v1.threads.cost({ path: { id: tw!.home } })).input).toBe(16);
  });

  it("a cost read during an ingest answers with the totals that ingest added", async () => {
    dir = mkdtempSync(join(tmpdir(), "wolf-cost-"));
    let finish: (() => void) | undefined;
    tw = await startTestWolf({ script: [], usageLedgerDir: dir, usageIngest: () => new Promise<void>((r) => (finish = r)) });
    const asked = tw.client.v1.threads.cost({ path: { id: tw.home } });
    await new Promise((r) => setTimeout(r, 200));
    appendLedger(dir, [row("a", tw.home, 7, 1)]);
    finish!();
    expect((await asked).input).toBe(7);
  });

  it("a thread with no rows has zero totals and a null usd; an unknown thread is not_found", async () => {
    dir = mkdtempSync(join(tmpdir(), "wolf-cost-"));
    tw = await startTestWolf({ script: [], usageLedgerDir: dir, usageIngest: async () => {} });
    expect(await tw.client.v1.threads.cost({ path: { id: tw.home } })).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      calls: 0,
      usd: null,
      partial: false,
    });
    await expect(tw.client.v1.threads.cost({ path: { id: "nope/nope" } })).rejects.toMatchObject({ code: "not_found" });
  });

  it("counts rows without a billing tag in the total only, and drops the split for that thread", async () => {
    dir = mkdtempSync(join(tmpdir(), "wolf-cost-"));
    tw = await startTestWolf({ script: [fauxAssistantMessage("ok")], usageLedgerDir: dir, usageIngest: async () => {}, usageIngestDebounceMs: 0 });
    const old = { ...row("o1", "testwolf/home", 1, 0.5) } as Partial<UsageEvent>;
    delete old.billing;
    appendLedger(dir, [old as UsageEvent, row("o2", "testwolf/home", 1, 0.25)]);
    const c = await tw.client.v1.threads.cost({ path: { id: tw.home } });
    expect(c.usd).toBe(0.75);
    expect(c.otherUsd).toBeUndefined();
    expect(c.apiUsd).toBeUndefined();
  });
});
