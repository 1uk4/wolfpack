import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { KnowledgeAdapter } from "@wolfpack/engine";
import { compareRuns } from "./report.js";
import { outsideRepo } from "./paths.js";
import { plan, runPlanned, worstUsd, type EvalCase, type Models, type RunOptions } from "./runner.js";

const models: Models = { main: { model: "claude-opus-5-6" }, smart: { model: "claude-sonnet-5-6" }, fast: { model: "claude-haiku-5-5" } };
const cases: EvalCase[] = [
  { id: "d1", prompt: "distill", input: "The valve likely sticks." },
  { id: "r1", prompt: "rules", input: "Situation.", expected: "ask_owner" },
];
const options: RunOptions = { models };

const fake = (data: unknown, costUsd: number): KnowledgeAdapter => ({
  extract: async () => ({ data: data as never, usage: { step: "", model: "", inputTokens: 1, outputTokens: 1, costUsd, timestamp: "" } }),
});

describe("writing eval run", () => {
  it("runs a memory case twice and a rules case three times on the main model, and --only keeps one prompt", () => {
    expect(plan(cases, options).map((p) => `${p.c.id}#${p.run} ${p.model}`)).toEqual([
      "d1#1 claude-sonnet-5-6",
      "d1#2 claude-sonnet-5-6",
      "r1#1 claude-opus-5-6",
      "r1#2 claude-opus-5-6",
      "r1#3 claude-opus-5-6",
    ]);
    expect(plan(cases, { ...options, only: "distill" }).map((p) => p.c.id)).toEqual(["d1", "d1"]);
  });

  it("refuses a budget or limit that is not a positive number", async () => {
    await expect(runPlanned(fake({}, 0), plan(cases, options), Number("8$"))).rejects.toThrow("--budget");
    expect(() => plan(cases, { ...options, limit: -1 })).toThrow("--limit");
  });

  it("stops before a call whose worst case would cross the spending limit, and resumes without repeating finished calls", async () => {
    const planned = plan(cases, { ...options, only: "distill" });
    const first = await runPlanned(fake({}, 0.6), planned, 1);
    expect(first.stoppedAtBudget).toBe(true);
    expect(first.skipped).toEqual(["d1#2"]);
    const resumed = await runPlanned(fake({}, 0.1), planned, 2, undefined, first);
    expect(resumed.results.map((r) => r.run)).toEqual([1, 2]);
    expect(resumed.spentUsd).toBeCloseTo(0.7);
  });

  it("counts a call that reports no usage at its worst case and warns", async () => {
    const silent: KnowledgeAdapter = {
      extract: async () => ({ data: {} as never, usage: { step: "", model: "", inputTokens: 0, outputTokens: 0, costUsd: 0, timestamp: "" } }),
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const planned = plan(cases, { ...options, only: "distill" }).slice(0, 1);
    const run = await runPlanned(silent, planned, 8);
    expect(run.spentUsd).toBe(worstUsd(planned));
    expect(run.spentUsd).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("refuses to write inside the wolf's den", () => {
    const home = mkdtempSync(join(tmpdir(), "writing-eval-test-"));
    expect(() => outsideRepo(join(home, "den", "run.json"), home)).toThrow("den");
    expect(outsideRepo(join(home, "scratch", "run.json"), home)).toMatch(/run\.json$/);
    rmSync(home, { recursive: true, force: true });
  });

  it("compares two runs: length change and the doubt the new output newly lost", async () => {
    const one = plan(cases, { ...options, only: "distill" });
    const base = await runPlanned(fake({ text: "The valve likely sticks." }, 0.01), one, 8);
    const next = await runPlanned(fake({ text: "The valve sticks." }, 0.01), one, 8);
    const report = compareRuns(base, next);
    expect(report).toContain("length -29.2%");
    expect(report).toContain('newly doubt lost (likely): "The valve likely sticks." -> "The valve sticks."');
  });

  it("refuses to compare a case recorded with different models", async () => {
    const only = { ...options, only: "distill" };
    const base = await runPlanned(fake({ text: "x" }, 0.01), plan(cases, only), 8);
    const other = { ...models, smart: { model: "claude-haiku-5-5" } };
    const next = await runPlanned(fake({ text: "x" }, 0.01), plan(cases, { ...only, models: other }), 8);
    expect(compareRuns(base, next)).toContain("d1: NOT COMPARED, the model differs");
  });

  it("refuses to compare a case whose input changed, and lists a case one run lacks", async () => {
    const base = await runPlanned(fake({ text: "x" }, 0.01), plan(cases, { ...options, only: "distill" }), 8);
    const changed = [
      { ...cases[0]!, input: "The pump likely sticks." },
      { id: "d2", prompt: "distill", input: "Other." },
    ];
    const next = await runPlanned(fake({ text: "x" }, 0.01), plan(changed, options), 8);
    const report = compareRuns(base, next);
    expect(report).toContain("d1: NOT COMPARED, the input changed");
    expect(report).toContain("d2 (not in the baseline run)");
  });
});
