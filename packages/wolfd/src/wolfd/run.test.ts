/** wolfd feeds the usage ledger itself: a finished turn triggers an ingest of this wolf's den (the break behind work-wolfpack-2lGbN3k). */
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage } from "./testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "./testing/test-wolf.js";

let tw: TestWolf | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
});

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("wolfd usage ingest", () => {
  it("never writes $HOME/.wolfpack/usage when the caller names no ledger dir", async () => {
    const fakeHome = fs.mkdtempSync(join(os.tmpdir(), "usage-home-"));
    const saved = { home: process.env.HOME, dir: process.env.WOLFPACK_USAGE_DIR };
    process.env.HOME = fakeHome;
    delete process.env.WOLFPACK_USAGE_DIR;
    try {
      tw = await startTestWolf({ script: [fauxAssistantMessage("one")], usageIngestDebounceMs: 20 });
      await tw.submit("a");
      await settle(500);
      expect(fs.existsSync(join(fakeHome, ".wolfpack"))).toBe(false);
    } finally {
      if (saved.home === undefined) delete process.env.HOME;
      else process.env.HOME = saved.home;
      if (saved.dir !== undefined) process.env.WOLFPACK_USAGE_DIR = saved.dir;
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("ingests this wolf's memory steps at start, then its whole den once after finished turns, debounced", async () => {
    const calls: Array<{ den: string; wolf: string; ledgerDir: string; engineOnly?: boolean }> = [];
    tw = await startTestWolf({
      script: [fauxAssistantMessage("one"), fauxAssistantMessage("two")],
      usageIngest: async (o) => void calls.push(o),
      usageIngestDebounceMs: 60,
      usageLedgerDir: "/tmp/ledger-for-test",
    });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await tw.submit("a");
    await tw.submit("b");
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    await settle(200);
    const call = { den: join(tw.wolf.config.den), wolf: "testwolf", ledgerDir: "/tmp/ledger-for-test" };
    expect(calls).toEqual([{ ...call, engineOnly: true }, call]);
  });

  it("logs an ingest failure once and still completes the turn", async () => {
    const lines: string[] = [];
    tw = await startTestWolf({
      script: [fauxAssistantMessage("one")],
      usageIngest: async () => {
        throw new Error("ledger disk full");
      },
      usageIngestDebounceMs: 20,
      log: (l) => lines.push(l),
    });
    const events = await tw.submit("a");
    expect(events.at(-1)).toMatchObject({ type: "turn-end", reason: "complete" });
    await vi.waitFor(() => expect(lines.filter((l) => l.includes("ledger disk full"))).toHaveLength(1));
  });
});
