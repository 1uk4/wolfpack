import { describe, expect, it } from "vitest";
import type { KnowledgeAdapter } from "@wolfpack/engine";
import { compareRuns } from "./report.js";
import { plan, runPlanned, type EvalCase, type Models, type RunOptions } from "./runner.js";

const models: Models = { main: { model: "claude-opus-5-6" }, smart: { model: "claude-sonnet-5-6" }, fast: { model: "claude-haiku-5-5" } };
const cases: EvalCase[] = [
  { id: "d1", prompt: "distill", input: "The valve likely sticks." },
  { id: "r1", prompt: "rules", input: "Situation.", expected: "ask_owner" },
];
const options: RunOptions = { models, budgetUsd: 8 };

/** The model boundary: answers with fixed data and a fixed cost. */
const fake = (data: unknown, costUsd: number): KnowledgeAdapter => ({
  extract: async () => ({ data: data as never, usage: { step: "", model: "", inputTokens: 1, outputTokens: 1, costUsd, timestamp: "" } }),
});

describe("writing eval run", () => {
  it("runs a rules case three times on the main model, and --only keeps one prompt", () => {
    expect(plan(cases, options).map((p) => `${p.c.id}#${p.run} ${p.model}`)).toEqual([
      "d1#1 claude-sonnet-5-6",
      "r1#1 claude-opus-5-6",
      "r1#2 claude-opus-5-6",
      "r1#3 claude-opus-5-6",
    ]);
    expect(plan(cases, { ...options, only: "distill" }).map((p) => p.c.id)).toEqual(["d1"]);
  });

  it("stops before the spending limit is crossed", async () => {
    const r = await runPlanned(fake({}, 0.999), plan(cases, options), 1);
    expect(r.stoppedAtBudget).toBe(true);
    expect(r.results).toHaveLength(1);
  });

  it("compares two runs: length change and the doubt the new output newly lost", async () => {
    const one = plan(cases, { ...options, only: "distill" });
    const base = await runPlanned(fake({ text: "The valve likely sticks." }, 0.01), one, 8);
    const next = await runPlanned(fake({ text: "The valve sticks." }, 0.01), one, 8);
    const report = compareRuns(base.results, next.results);
    expect(report).toContain("length -29.2%");
    expect(report).toContain('doubt "likely" newly reduced');
  });
});
