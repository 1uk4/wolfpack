import { describe, expect, it } from "vitest";
import { MemoryPlanSchema, MemorySettingsPatchSchema, MemorySettingsViewSchema } from "./memory.js";

const live = { tokens: null, costUsd: null, costState: "ok" as const };
const s = <T>(value: T) => ({ value, default: value, source: "default" as const, live });

describe("memory settings and plan shapes", () => {
  it("rejects a patch that names send, dailyPass, budget or any unknown field", () => {
    expect(MemorySettingsPatchSchema.safeParse({ consolidate: { threshold: 30000 }, promote: { auto: true } }).success).toBe(true);
    expect(MemorySettingsPatchSchema.safeParse({ consolidate: { send: "changed+index" } }).success).toBe(false);
    expect(MemorySettingsPatchSchema.safeParse({ promote: { dailyPass: false } }).success).toBe(false);
    expect(MemorySettingsPatchSchema.safeParse({ budget: { value: null } }).success).toBe(false);
    expect(MemorySettingsPatchSchema.safeParse({ consolidate: { trigger: "daily" } }).success).toBe(false);
  });

  it("parses a settings view with today's defaults and a null budget", () => {
    const view = {
      etag: "0123456789abcdef",
      observe: s(true),
      consolidate: { trigger: s("hybrid"), threshold: s(20000), interval: s("4h"), poolTarget: s(10000), maxTopics: s(40), send: s("changed+index") },
      record: { mode: s("append") },
      promote: { auto: s(false), dailyPass: true },
      extract: { onThreadEnd: s(false) },
      budget: { value: null, source: "pack" },
    };
    expect(MemorySettingsViewSchema.safeParse(view).success).toBe(true);
    expect(MemorySettingsViewSchema.safeParse({ ...view, extra: 1 }).success).toBe(false);
  });

  it("parses a plan with extract null and a paged topic list", () => {
    const plan = {
      generatedAt: "2026-12-02T10:00:00.000Z",
      wolf: "ranger",
      consolidate: {
        trigger: { mode: "hybrid", state: "idle", poolTokens: 120, threshold: 20000, nextTimerAt: null },
        input: { tokens: 900, templateTokens: 300, observationTokens: 120, fullTokens: 400, indexTokens: 80, marker: "snapshot" },
        cost: { state: "ok", usd: 0.01, model: "m" },
        topics: { items: [{ id: "t1", title: "T", mode: "full", tokens: 400 }], next: "c2" },
        attemptsMax: 3,
      },
      extract: null,
    };
    expect(MemoryPlanSchema.safeParse(plan).success).toBe(true);
    expect(MemoryPlanSchema.safeParse({ ...plan, extract: {} }).success).toBe(false);
  });
});
