import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLedger, createConvThreadMap, convThreadsFile, type UsageEvent } from "@wolfpack/usage";
import { childThreadStore } from "../../children/store/child-threads-store.js";
import type { ChildRecord } from "../../children/store/subagent-store.js";
import { ThreadCosts } from "../thread-cost.js";

const HOME = "testwolf/home";
const FEAT = "testwolf/feature-work-wolfpack-feat0001";
let den: string;
let ledger: string;
beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "wolf-split-"));
  ledger = join(den, "ledger");
});
afterEach(() => rmSync(den, { recursive: true, force: true }));

let n = 0;
const row = (over: Partial<UsageEvent>): UsageEvent => ({
  id: `r${++n}`,
  ts: "2026-12-10T12:00:00.000Z",
  wolf: "testwolf",
  source: "durable",
  use: "main",
  provider: "anthropic",
  billing: "api",
  model: "m",
  input: 1,
  output: 2,
  cacheRead: 3,
  cacheWrite: 4,
  costUsd: 0.5,
  costSource: "computed",
  machine: "here",
  ...over,
});
const child = (conv: string, over: Partial<ChildRecord> = {}): ChildRecord =>
  ({
    id: `testwolf/sub-${conv}`,
    conversationId: conv,
    parentThreadId: HOME,
    agent: "worker",
    name: `job-${conv}`,
    state: "done",
    startedAt: "2026-12-10T00:00:00.000Z",
    tokens: 0,
    ...over,
  }) as ChildRecord;
const open = (timeZone = "UTC") =>
  new ThreadCosts(ledger, { split: { wolf: "testwolf", den, machine: "here", timeZone, now: () => new Date("2026-12-11T12:00:00Z") } });

describe("thread cost split", () => {
  it("counts helper rows for their parent, once each across seed and refresh, and keeps them after the record is removed and wolfd restarts", async () => {
    const store = childThreadStore(den);
    store.save([child("7"), child("8", { agent: "scout", parentThreadId: "testwolf/sub-7" })]);
    appendLedger(ledger, [row({ thread: HOME }), row({ session: "conv-7", use: "subagent:worker" })]);
    const costs = open();
    expect((await costs.split(HOME)).total.calls).toBe(2);
    appendLedger(ledger, [row({ session: "conv-8", use: "subagent:scout", costUsd: 2 })]);
    await costs.refresh();
    await costs.refresh();
    store.save([]);
    for (const c of [costs, open()]) {
      const s = await c.split(HOME);
      expect(s.total).toMatchObject({ calls: 3, input: 3, apiUsd: 3 });
      expect(s.own).toMatchObject({ calls: 1, apiUsd: 0.5 });
      expect(s.helperCount).toBe(2);
      expect(s.byAgent.map((a) => [a.agent, a.count, a.sums.apiUsd])).toEqual([
        ["scout", 1, 2],
        ["worker", 1, 0.5],
      ]);
      expect(s.topHelpers.map((h) => [h.id, h.name])).toEqual([
        ["testwolf/sub-8", "job-8"],
        ["testwolf/sub-7", "job-7"],
      ]);
    }
  });

  it("fills the parent links from the records already on disk, attributes a link written after its rows, and leaves an unknown helper out", async () => {
    childThreadStore(den).save([child("7")]);
    rmSync(join(den, "wolfd", "child-parents.json"));
    childThreadStore(den).load();
    appendLedger(ledger, [row({ session: "conv-7" }), row({ session: "conv-9" }), row({ session: "conv-99" })]);
    const costs = open();
    expect((await costs.split(HOME)).total.calls).toBe(1);
    childThreadStore(den).save([child("9")]);
    expect((await costs.split(HOME)).total.calls).toBe(2);
  });

  it("never turns an unknown price into dollars and keeps the billing kinds apart", async () => {
    appendLedger(ledger, [
      row({ thread: HOME, costUsd: undefined, costSource: "unknown" }),
      row({ thread: HOME, billing: "subscription", costUsd: 2 }),
      row({ thread: HOME, billing: "mystery", provider: "mystery", costUsd: 4 }),
    ]);
    expect((await open().split(HOME)).total).toMatchObject({ calls: 3, input: 3, unpriced: 1, apiUsd: 0, notionalUsd: 2, otherUsd: 4 });
  });

  it("puts a call on the owner's calendar day", async () => {
    appendLedger(ledger, [row({ thread: HOME, ts: "2026-12-10T22:30:00.000Z" }), row({ thread: HOME, ts: "2026-12-10T23:30:00.000Z" })]);
    const s = await open("Europe/Berlin").split(HOME);
    expect(s.byDay.map((d) => [d.day, d.sums.calls])).toEqual([
      ["2026-12-11", 1],
      ["2026-12-10", 1],
    ]);
    expect(s.today).toBe("2026-12-11");
  });

  it("puts calls minutes apart on different days where midnight falls on a half hour", async () => {
    appendLedger(ledger, [row({ thread: HOME, ts: "2026-12-10T18:20:00.000Z" }), row({ thread: HOME, ts: "2026-12-10T18:40:00.000Z" })]);
    const s = await open("Asia/Kolkata").split(HOME);
    expect(s.byDay.map((d) => [d.day, d.sums.calls])).toEqual([
      ["2026-12-11", 1],
      ["2026-12-10", 1],
    ]);
  });

  it("splits by task, and gives a home thread the feature threads' sum outside its total", async () => {
    childThreadStore(den).save([child("7", { parentThreadId: FEAT, taskId: "work-wolfpack-task0001" })]);
    createConvThreadMap({ file: convThreadsFile(den) }).record("5", FEAT);
    appendLedger(ledger, [
      row({ thread: HOME }),
      row({ session: "conv-5", item: "work-wolfpack-feat0001" }),
      row({ session: "conv-7", item: "work-wolfpack-feat0001" }),
      row({ session: "conv-5", item: "work-wolfpack-task0002" }),
      row({ session: "conv-5", machine: "elsewhere" }),
    ]);
    const costs = open();
    const home = await costs.split(HOME);
    expect(home.total.calls).toBe(1);
    expect(home.featureThreads).toMatchObject({ calls: 3, apiUsd: 1.5 });
    const feature = await costs.split(FEAT, "work-wolfpack-feat0001");
    expect(feature.featureThreads).toBeUndefined();
    expect(feature.byTask.map((t) => [t.taskId, t.sums.calls])).toEqual([
      [null, 1],
      ["work-wolfpack-task0001", 1],
      ["work-wolfpack-task0002", 1],
    ]);
  });

  it("uses the host's time zone instead of failing on an invalid one", async () => {
    appendLedger(ledger, [row({ thread: HOME })]);
    expect((await open("Not/AZone").split(HOME)).byDay).toHaveLength(1);
  });

  it("keeps the links of removed helpers when the links file cannot be read for a moment", async () => {
    const store = childThreadStore(den);
    const file = join(den, "wolfd", "child-parents.json");
    store.save([child("7")]);
    chmodSync(file, 0o000);
    store.save([child("9")]);
    chmodSync(file, 0o600);
    appendLedger(ledger, [row({ session: "conv-7" })]);
    expect((await open().split(HOME)).total.calls).toBe(1);
  });

  it("says the answer is partial when the helper links cannot be parsed", async () => {
    childThreadStore(den).save([child("7")]);
    writeFileSync(join(den, "wolfd", "child-parents.json"), "{torn");
    appendLedger(ledger, [row({ thread: HOME })]);
    expect((await open().split(HOME)).partial).toBe(true);
  });

  it("ranks helpers by tokens out when their money is of different billing kinds", async () => {
    childThreadStore(den).save([child("7"), child("8")]);
    appendLedger(ledger, [row({ session: "conv-7", costUsd: 5, output: 1 }), row({ session: "conv-8", billing: "subscription", costUsd: 1, output: 100 })]);
    expect((await open().split(HOME)).topHelpers.map((h) => h.id)).toEqual(["testwolf/sub-8", "testwolf/sub-7"]);
  });
});
