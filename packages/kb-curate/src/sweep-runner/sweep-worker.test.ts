import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine, ModelTable } from "@wolfpack/engine";

let failWith: Error;
const engine = {
  call: async (step: string, schema: { parse: (v: unknown) => unknown }) => {
    if (step === "classifyToSection") return schema.parse({ section: "NEW", confidence: "low" });
    throw failWith;
  },
  usage: { summarize: () => ({}) },
} as unknown as Engine;

import { runSweepTick } from "../librarian/index.js";
import { SweepManager } from "./sweep-worker.js";

describe("SweepManager alerts", () => {
  let base: string;
  let mgr: SweepManager;
  const msgs: string[] = [];
  const inbox = () => join(base, "ops", "inbox", "w1");

  const tick = async () => {
    await mgr.start();
    while (mgr.isRunning()) await new Promise((r) => setTimeout(r, 5));
  };

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-harness-"));
    mkdirSync(inbox(), { recursive: true });
    mkdirSync(join(base, "kb", "domains", "wp", "entries"), { recursive: true });
    writeFileSync(join(base, "kb", "workspaces.json"), JSON.stringify({ workspaces: [{ name: "wp" }] })); // the declared set KbSync writes; the sweep gate fails closed without it
    writeFileSync(
      join(inbox(), "bad.md"),
      "---\nfrom: w1\nden_topic_id: bad\nchange: create\ncontent_hash: ba0d\nprev_hash: null\ndomain_hint: wp\nsubmitted: 2026-10-10T01:00:00Z\n---\n\n# bad\n\nbody\n",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ embedding: [1, 0, 0] }))),
    );
    vi.spyOn(console, "log").mockImplementation(() => {});
    msgs.length = 0;
    mgr = new SweepManager(
      {
        kbBase: join(base, "kb"),
        kbOps: join(base, "ops"),
        denLocal: join(base, "den"),
        models: { tiers: { smart: { provider: "anthropic", model: "x" } } } as unknown as ModelTable,
        sweepTick: (opts) => runSweepTick({ ...opts, createEngine: () => engine }),
      },
      (m) => msgs.push(m),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(base, { recursive: true, force: true });
  });

  it("alerts when an item is parked, then one drained message, and no per-item or complete chatter", async () => {
    failWith = new Error("model returned junk");
    for (let i = 0; i < 3; i++) await tick();
    expect(readdirSync(inbox()).filter((f) => f.endsWith(".md"))).toEqual([]);
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toBe("sweep: parked w1/bad — failed 3 times: model returned junk");
    expect(msgs[1]).toMatch(/^sweep: inbox drained — 1 processed \(0 merged, 0 created, 1 parked, 2 failed\) since \d\d:\d\d$/);
  });

  it("an outage sends one down alert, skips ticks in backoff, and parks nothing", async () => {
    failWith = Object.assign(new Error("Overloaded"), { status: 529 });
    for (let i = 0; i < 4; i++) await tick();
    expect(msgs).toEqual(["sweep paused: Overloaded, retrying with backoff"]);
    expect(readdirSync(inbox()).filter((f) => f.endsWith(".md"))).toEqual(["bad.md"]);
  });

  it("runs the shared sweep tick when no sweepTick is given", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const plain = new SweepManager(
      {
        kbBase: join(base, "kb"),
        kbOps: join(base, "ops"),
        denLocal: join(base, "den"),
        models: { tiers: { smart: { provider: "anthropic", model: "x" } } } as unknown as ModelTable,
      },
      (m) => msgs.push(m),
    );
    await plain.start();
    while (plain.isRunning()) await new Promise((r) => setTimeout(r, 5));
    expect(msgs).toEqual([expect.stringMatching(/^❌ Sweep failed: ANTHROPIC_API_KEY is required/)]);
  });
});
