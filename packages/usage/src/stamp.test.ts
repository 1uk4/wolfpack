import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ingestUsage } from "./ingest.js";
import { readLedger } from "./ledger.js";
import { createStampRegistry, machineId } from "./stamp.js";
import type { UsageEvent } from "./usage-log.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usage-stamp-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const row = (ts: string, session: string, over: Partial<UsageEvent> = {}): UsageEvent => ({
  ts,
  wolf: "howler",
  source: "durable",
  session,
  use: "main",
  provider: "anthropic",
  billing: "api",
  model: "m",
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  costSource: "unknown",
  ...over,
});

describe("machineId", () => {
  it("is WOLFPACK_MACHINE_ID when set, else the OS hostname", () => {
    expect(machineId({ WOLFPACK_MACHINE_ID: " mac-1 " }, () => "host.local")).toBe("mac-1");
    expect(machineId({}, () => "host.local")).toBe("host.local");
    expect(machineId({ WOLFPACK_MACHINE_ID: "  " }, () => "host.local")).toBe("host.local");
  });
});

describe("stamp registry", () => {
  const file = () => path.join(tmp, "stamps.json");

  it("stamps a row with the first boundary at or after it, so a later rebind does not change it", () => {
    const reg = createStampRegistry({ file: file() });
    reg.snapshot({ session: "conv-3", machine: "mac-1", workspace: "/w/a", item: "work-x-AAA", at: "2026-12-01T10:00:10Z" });
    reg.snapshot({ session: "conv-3", machine: "mac-1", workspace: "/w/a", item: "work-x-BBB", at: "2026-12-01T10:05:00Z" });
    expect(reg.apply(row("2026-12-01T10:00:05Z", "conv-3"))).toMatchObject({ machine: "mac-1", workspace: "/w/a", item: "work-x-AAA" });
    expect(reg.apply(row("2026-12-01T10:03:00Z", "conv-3")).item).toBe("work-x-BBB");
    // just after the last boundary (inside the debounce window): the latest snapshot
    expect(reg.apply(row("2026-12-01T10:05:30Z", "conv-3")).item).toBe("work-x-BBB");
  });

  it("leaves a row unstamped when it is newer than the latest boundary by more than the debounce window", () => {
    const reg = createStampRegistry({ file: file() });
    reg.snapshot({ session: "conv-3", machine: "mac-1", item: "work-x-AAA", at: "2026-12-01T10:00:00Z" });
    const late = row("2026-12-01T10:02:00Z", "conv-3");
    expect(reg.apply(late)).toEqual(late);
  });

  it("caps snapshots per session and sessions overall, so a busy session does not evict a quiet one", () => {
    const reg = createStampRegistry({ file: file(), max: 2, maxSessions: 2 });
    reg.snapshot({ session: "quiet", machine: "m", item: "work-x-Q", at: "2026-12-01T10:00:00Z" });
    for (let i = 1; i <= 5; i++) reg.snapshot({ session: "busy", machine: "m", item: `work-x-${i}`, at: `2026-12-01T10:0${i}:00Z` });
    expect(reg.apply(row("2026-12-01T09:59:00Z", "quiet")).item).toBe("work-x-Q");
    expect(reg.apply(row("2026-12-01T09:59:00Z", "busy")).item).toBe("work-x-4");
    // a third session pushes out the oldest session
    reg.snapshot({ session: "third", machine: "m", item: "work-x-T", at: "2026-12-01T11:00:00Z" });
    const gone = row("2026-12-01T09:59:00Z", "quiet");
    expect(reg.apply(gone)).toEqual(gone);
    expect(reg.apply(row("2026-12-01T10:59:00Z", "third")).item).toBe("work-x-T");
  });

  it("moves a re-pinned session to the newest slot, and ignores malformed pins on load", () => {
    const reg = createStampRegistry({ file: file(), maxPins: 2 });
    reg.pin({ session: "a", machine: "m", item: "work-x-A" });
    reg.pin({ session: "b", machine: "m", item: "work-x-B" });
    reg.pin({ session: "a", machine: "m", item: "work-x-A" });
    reg.pin({ session: "c", machine: "m", item: "work-x-C" });
    const b = row("2026-12-01T10:00:00Z", "b");
    expect(reg.apply(b)).toEqual(b);
    expect(reg.apply(row("2026-12-01T10:00:00Z", "a")).item).toBe("work-x-A");

    fs.writeFileSync(file(), JSON.stringify({ snapshots: [], pins: { x: "junk", y: { session: "y", machine: 5, item: 7 } } }));
    const loaded = createStampRegistry({ file: file() });
    const y = row("2026-12-01T10:00:00Z", "y");
    expect(loaded.apply(y)).toEqual(y);
  });

  it("leaves an unbound turn without an item and rows of unknown sessions untouched", () => {
    const reg = createStampRegistry({ file: file() });
    reg.snapshot({ session: "conv-3", machine: "mac-1", workspace: "/w/a", at: "2026-12-01T10:00:10Z" });
    expect(reg.apply(row("2026-12-01T10:00:05Z", "conv-3")).item).toBeUndefined();
    const other = row("2026-12-01T10:00:05Z", "conv-9");
    expect(reg.apply(other)).toEqual(other);
  });

  it("stamps a subagent's rows with the parent's item, surviving a restart", () => {
    createStampRegistry({ file: file() }).pin({ session: "conv-8", machine: "mac-1", workspace: "/w/wt", item: "work-x-PAR" });
    const reg = createStampRegistry({ file: file() });
    expect(reg.apply(row("2026-12-01T10:00:05Z", "conv-8", { use: "subagent:worker" }))).toMatchObject({
      item: "work-x-PAR",
      workspace: "/w/wt",
      machine: "mac-1",
    });
  });

  it("keeps at most `max` snapshots, dropping the oldest", () => {
    const reg = createStampRegistry({ file: file(), max: 3 });
    for (let i = 1; i <= 5; i++) reg.snapshot({ session: "conv-1", machine: "m", item: `work-x-${i}`, at: `2026-12-01T10:0${i}:00Z` });
    // the oldest two are gone: a row before them falls to the earliest kept boundary
    expect(reg.apply(row("2026-12-01T10:00:30Z", "conv-1")).item).toBe("work-x-3");
  });

  it("never overwrites a field the row already carries", () => {
    const reg = createStampRegistry({ file: file() });
    reg.snapshot({ session: "conv-3", machine: "mac-1", item: "work-x-AAA", at: "2026-12-01T10:00:10Z" });
    expect(reg.apply(row("2026-12-01T10:00:05Z", "conv-3", { machine: "other" })).machine).toBe("other");
  });
});

describe("ingest with a stamp", () => {
  it("stamps new rows only and never rewrites rows already in the ledger", async () => {
    const den = path.join(tmp, "den");
    const ledgerDir = path.join(tmp, "ledger");
    fs.mkdirSync(path.join(den, "usage"), { recursive: true });
    const log = path.join(den, "usage", "2026-12.jsonl");
    const line = (ts: string, out: number) => JSON.stringify(row(ts, "conv-3", { source: "engine", output: out }));
    fs.writeFileSync(log, line("2026-12-01T10:00:05Z", 1) + "\n");
    const reg = createStampRegistry({ file: path.join(tmp, "stamps.json") });
    reg.snapshot({ session: "conv-3", machine: "mac-1", item: "work-x-AAA", at: "2026-12-01T10:00:10Z" });
    const opts = { ledgerDir, wolvesRoot: path.join(tmp, "none"), hosts: [], dens: [{ den, wolf: "howler", host: "local" }], stamp: reg.apply };
    await ingestUsage(opts);
    expect(readLedger(ledgerDir)[0]).toMatchObject({ output: 1, machine: "mac-1", item: "work-x-AAA" });

    // rebind after the first ingest: the stored row stays as it was; the new row gets the new item
    reg.snapshot({ session: "conv-3", machine: "mac-1", item: "work-x-BBB", at: "2026-12-01T10:06:00Z" });
    fs.appendFileSync(log, line("2026-12-01T10:05:00Z", 2) + "\n");
    await ingestUsage(opts);
    expect(readLedger(ledgerDir).map((r) => [r.output, r.item])).toEqual([
      [1, "work-x-AAA"],
      [2, "work-x-BBB"],
    ]);
  });
});
