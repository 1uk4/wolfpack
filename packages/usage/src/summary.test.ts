import { describe, expect, it } from "vitest";
import { defaultLedgerDir } from "./ledger.js";
import { summarizeEvents, summarizeMachineDays } from "./summary.js";
import type { UsageEvent } from "./usage-log.js";

const ev = (o: Partial<UsageEvent>): UsageEvent =>
  ({
    id: "x",
    ts: "2026-12-01T10:00:00Z",
    wolf: "ranger",
    source: "engine",
    use: "main",
    provider: "anthropic",
    billing: "api",
    model: "m1",
    input: 100,
    output: 50,
    cacheRead: 10,
    cacheWrite: 5,
    costUsd: 0.5,
    costSource: "reported",
    ...o,
  }) as UsageEvent;

describe("summarizeEvents", () => {
  it("groups by UTC day, wolf, workspace, step, item and model, and splits dollars by billing", () => {
    const rows = summarizeEvents(
      [
        ev({ id: "1" }),
        ev({ id: "2", costUsd: 0.25 }), // same group: added up
        ev({ id: "3", billing: "subscription", costUsd: 1.5, use: "subagent", workspace: "acme", item: "work-acme-1" }),
        ev({ id: "4", use: "step:observe", billing: "openrouter", costUsd: 0.1 }),
        ev({ id: "5", costSource: "unknown", costUsd: undefined, wolf: "howler" }),
        ev({ id: "6", ts: "2026-12-02T00:00:01Z", step: "tidy", use: "step:tidy" }),
      ],
      "alpha",
    );
    expect(rows).toEqual([
      {
        day: "2026-12-01",
        machine: "alpha",
        wolf: "ranger",
        step: "chat",
        model: "m1",
        calls: 2,
        input: 200,
        output: 100,
        cacheRead: 20,
        cacheWrite: 10,
        apiUsd: 0.75,
        notionalUsd: 0,
        otherUsd: 0,
        unpriced: 0,
      },
      {
        day: "2026-12-01",
        machine: "alpha",
        wolf: "ranger",
        workspace: "acme",
        step: "subagent",
        item: "work-acme-1",
        model: "m1",
        calls: 1,
        input: 100,
        output: 50,
        cacheRead: 10,
        cacheWrite: 5,
        apiUsd: 0,
        notionalUsd: 1.5,
        otherUsd: 0,
        unpriced: 0,
      },
      {
        day: "2026-12-01",
        machine: "alpha",
        wolf: "ranger",
        step: "observe",
        model: "m1",
        calls: 1,
        input: 100,
        output: 50,
        cacheRead: 10,
        cacheWrite: 5,
        apiUsd: 0,
        notionalUsd: 0,
        otherUsd: 0.1,
        unpriced: 0,
      },
      {
        day: "2026-12-01",
        machine: "alpha",
        wolf: "howler",
        step: "chat",
        model: "m1",
        calls: 1,
        input: 100,
        output: 50,
        cacheRead: 10,
        cacheWrite: 5,
        apiUsd: 0,
        notionalUsd: 0,
        otherUsd: 0,
        unpriced: 1,
      },
      {
        day: "2026-12-02",
        machine: "alpha",
        wolf: "ranger",
        step: "tidy",
        model: "m1",
        calls: 1,
        input: 100,
        output: 50,
        cacheRead: 10,
        cacheWrite: 5,
        apiUsd: 0.5,
        notionalUsd: 0,
        otherUsd: 0,
        unpriced: 0,
      },
    ]);
  });

  it("labels every ledger source value as main thread, sub-agent or memory, and leaves the unknown as other", () => {
    const stepFor = (o: Partial<UsageEvent>) => summarizeEvents([ev(o)], "alpha")[0]!.step;
    const cases: [use: string, stored: UsageEvent["step"], step: string][] = [
      ["main", undefined, "chat"],
      ["subagent", undefined, "subagent"],
      ["subagent:worker", undefined, "subagent"],
      ["subagent:unknown", undefined, "subagent"],
      ["step:classify", undefined, "observe"],
      ["step:consolidate", undefined, "consolidate"],
      ["step:distill", undefined, "distill"],
      ["step:workRecord", undefined, "consolidate"],
      ["step:workDistill", undefined, "graduation"],
      ["step:workTidy", undefined, "tidy"],
      ["step:workLog", undefined, "consolidate"],
      ["step:workLog", "other", "consolidate"],
      ["step:workCompact", "other", "consolidate"],
      ["step:produce", undefined, "curate"],
      ["step:contradict", undefined, "curate"],
      ["step:classifyToSection", undefined, "curate"],
      ["step:matchSubject", undefined, "curate"],
      ["step:confirmSubject", undefined, "curate"],
      ["step:sectionSummary", undefined, "curate"],
      ["step:labelSection", undefined, "curate"],
      ["step:splitSection", undefined, "curate"],
      ["step:observe", undefined, "observe"],
      ["step:constructor", undefined, "other"],
      ["estimate", undefined, "other"],
    ];
    for (const [use, step, want] of cases) expect([use, stepFor({ use, step })]).toEqual([use, want]);
  });

  it("keeps a machine's own days, counting unstamped rows as that machine and leaving other machines out", () => {
    const days = summarizeMachineDays([ev({ id: "1" }), ev({ id: "2", machine: "alpha" }), ev({ id: "3", machine: "bravo" })], "alpha");
    expect([...days.keys()]).toEqual(["2026-12-01"]);
    expect(days.get("2026-12-01")).toEqual([
      {
        wolf: "ranger",
        step: "chat",
        model: "m1",
        calls: 2,
        input: 200,
        output: 100,
        cacheRead: 20,
        cacheWrite: 10,
        apiUsd: 1,
        notionalUsd: 0,
        otherUsd: 0,
        unpriced: 0,
      },
    ]);
  });
});

describe("defaultLedgerDir", () => {
  it("honours WOLFPACK_USAGE_DIR and otherwise lives under ~/.wolfpack/usage", () => {
    expect(defaultLedgerDir({ WOLFPACK_USAGE_DIR: "/tmp/demo-usage" })).toBe("/tmp/demo-usage");
    expect(defaultLedgerDir({})).toMatch(/\.wolfpack[\\/]usage$/);
  });
});
