import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { aggregate } from "./aggregate.js";
import { appendLedger, readLedger } from "./ledger.js";
import { convThreadsFile, createConvThreadMap, resolveThreads } from "./thread-map.js";
import type { UsageEvent } from "./usage-log.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "thread-map-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const row = (session: string, extra: Partial<UsageEvent> = {}): UsageEvent => ({
  ts: "2026-12-01T10:00:00.000Z",
  wolf: "alpha",
  source: "durable",
  session,
  use: "main",
  provider: "anthropic",
  billing: "api",
  model: "m",
  input: 10,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  costSource: "unknown",
  ...extra,
});

describe("conversation -> thread lookup for usage", () => {
  it("resolves an old conv-<id> row to its thread at read time, without rewriting the ledger", () => {
    const ledger = path.join(dir, "ledger");
    appendLedger(ledger, [row("conv-3"), row("conv-9")]);
    const file = path.join(ledger, "2026-12.jsonl");
    const before = fs.readFileSync(file);

    const map = createConvThreadMap({ file: convThreadsFile(path.join(dir, "den")) });
    map.record("3", "alpha/feature-AAAAAAA");
    const events = resolveThreads(readLedger(ledger), () => map);

    expect(events.map((e) => e.thread)).toEqual(["alpha/feature-AAAAAAA", undefined]); // conv-9 is unknown: unthreaded, no error
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });

  it("keeps the map across a restart and drops the conversations of removed threads when it is replaced", () => {
    const f = convThreadsFile(path.join(dir, "den"));
    createConvThreadMap({ file: f }).replaceAll([
      { cid: "1", threadId: "alpha/home" },
      { cid: "3", threadId: "alpha/feature-AAAAAAA" },
    ]);
    const reopened = createConvThreadMap({ file: f });
    expect(reopened.resolve("conv-3")).toBe("alpha/feature-AAAAAAA");
    reopened.replaceAll([{ cid: "1", threadId: "alpha/home" }]);
    expect(createConvThreadMap({ file: f }).resolve("conv-3")).toBeUndefined();
  });

  it("does not use one wolf's map for another wolf's rows", () => {
    const map = createConvThreadMap({ file: convThreadsFile(path.join(dir, "den")) });
    map.record("3", "alpha/feature-AAAAAAA");
    const out = resolveThreads([row("conv-3", { wolf: "ranger" })], (w) => (w === "alpha" ? map : undefined));
    expect(out[0]!.thread).toBeUndefined();
  });

  it("groups and filters by thread; a row that already has a thread keeps it", () => {
    const events = [
      row("conv-3", { thread: "alpha/feature-AAAAAAA" }),
      row("conv-3", { thread: "alpha/feature-AAAAAAA" }),
      row("conv-1", { thread: "alpha/home" }),
      row("conv-7"),
    ];
    expect(aggregate(events, "thread").rows.map((r) => [r.key, r.calls])).toEqual([
      ["alpha/feature-AAAAAAA", 2],
      ["(none)", 1],
      ["alpha/home", 1],
    ]);
    expect(aggregate(events, "model", { thread: "alpha/home" }).total.calls).toBe(1);
    const map = createConvThreadMap({ file: convThreadsFile(path.join(dir, "den")) });
    map.record("3", "alpha/other");
    expect(resolveThreads([events[0]!], () => map)[0]!.thread).toBe("alpha/feature-AAAAAAA");
  });
});
