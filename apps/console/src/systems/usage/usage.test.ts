// wolfpack-test: no-cache
/** Seams: src/systems/usage model (ranges, grouping, add-up, limits) and the system's import guard. The rendered page is usage-view.test.tsx. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { allWeeks, distinctColors, limitProviders, monthDays, projectRows, rangeOf, resetText, threadGroups, weekDays, wolfRows } from "./model/usage-model.ts";

const m = { calls: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 0, otherUsd: 0, unpriced: 0 };
const g = (key: string, apiUsd: number, more: Partial<typeof m> & { title?: string | null } = {}) => ({ ...m, key, apiUsd, ...more });
// Wednesday 30 December 2026, 15:00 UTC.
const NOW = new Date("2026-12-30T15:00:00Z");
const DAYS = [
  g("2026-10-07", 4),
  g("2026-12-01", 3),
  g("2026-12-21", 10),
  g("2026-12-23", 7),
  g("2026-12-28", 1, { notionalUsd: 2, otherUsd: 3, unpriced: 4 }),
  g("2026-12-30", 5),
];

describe("usage ranges", () => {
  it("takes Monday, the 1st or the first recorded day up to today, with value, paid and unpriced of just those days", () => {
    assert.deepEqual(rangeOf("week", DAYS, NOW), { since: "2026-12-28", when: "28–30 Dec", value: 11, paid: 6, unpriced: 4 });
    assert.deepEqual(rangeOf("month", DAYS, NOW), { since: "2026-12-01", when: "1–30 Dec", value: 31, paid: 26, unpriced: 4 });
    assert.deepEqual(rangeOf("all", DAYS, NOW), { since: undefined, when: "7 Oct – 30 Dec", value: 35, paid: 30, unpriced: 4 });
  });

  it("shows this week against last week, leaving days still to come without a value", () => {
    const week = weekDays(DAYS, NOW);
    assert.deepEqual(
      week.map((d) => [d.label, d.value, d.ghost]),
      [
        ["Mon 28 Dec", 6, 10],
        ["Tue 29 Dec", 0, 0],
        ["Wed 30 Dec", 5, 7],
        ["Thu 31 Dec", null, 0],
        ["Fri 1 Jan", null, 0],
        ["Sat 2 Jan", null, 0],
        ["Sun 3 Jan", null, 0],
      ],
    );
  });

  it("lists the month's days to date and starts the calendar on the 1st's weekday", () => {
    const month = monthDays(DAYS, NOW);
    assert.equal(month.offset, 1); // 1 December 2026 is a Tuesday
    assert.equal(month.days.length, 30);
    assert.deepEqual(month.days[0], { label: "Tue 1 Dec", value: 3 });
  });

  it("sums all time by Monday week and names the unfinished last week's length", () => {
    const weeks = allWeeks(DAYS, NOW);
    assert.equal(weeks.length, 13);
    assert.deepEqual(weeks[0], { label: "Week 5 Oct", short: "5 Oct", value: 4, days: 7 });
    assert.deepEqual(weeks.at(-1), { label: "Week 28 Dec · 3 days", short: "28 Dec", value: 11, days: 3 });
  });
});

describe("usage breakdowns", () => {
  it("groups steps into main, sub-agents, memory and Other so the parts add up to the total", () => {
    const steps = ["chat", "subagent", "observe", "consolidate", "distill", "graduation", "tidy", "curate"].map((s) => g(s, 1));
    assert.deepEqual(
      threadGroups(steps).map((t) => [t.id, t.value]),
      [
        ["main", 1],
        ["sub", 1],
        ["memory", 6],
      ],
    );
    const withOther = threadGroups([...steps, g("other", 2), g("brand-new", 1)]);
    assert.deepEqual(withOther.at(-1), { id: "other", label: "Other", value: 3, share: 3 / 11 });
  });

  it("keeps the top five projects, sums the rest as Other, sets No project apart and never shows an id for a missing title", () => {
    const rows = projectRows([
      g("(none)", 100),
      ...[9, 8, 7, 6].map((v) => g(`work-x-${v}`, v, { title: `P${v}` })),
      g("work-x-abc", 5, { title: null }),
      g("work-x-def", 2, { title: "P2" }),
      g("work-x-ghi", 1, { title: "P1" }),
    ]);
    assert.deepEqual(
      rows.rows.map((r) => [r.name, r.value, r.kind]),
      [
        ["P9", 9, "project"],
        ["P8", 8, "project"],
        ["P7", 7, "project"],
        ["P6", 6, "project"],
        ["Untitled project", 5, "project"],
        ["Other", 3, "rest"],
        ["No project", 100, "rest"],
      ],
    );
    assert.equal(rows.scale, 11.25);
  });

  it("keeps the four biggest wolves and folds two or more others into one", () => {
    const rows = wolfRows([g("a", 1), g("b", 6), g("c", 5), g("d", 4), g("e", 3), g("f", 2)]);
    assert.deepEqual(
      rows.map((r) => [r.name, r.value]),
      [
        ["b", 6],
        ["c", 5],
        ["d", 4],
        ["e", 3],
        ["Others", 3],
      ],
    );
  });
});

describe("wolf colours", () => {
  it("keeps the first wolf's own colour and gives a repeat one no other wolf has", () => {
    assert.deepEqual(distinctColors(["yellow", "blue", "yellow", "red"]), ["yellow", "blue", "green", "red"]);
  });
});

const entry = (key: string, limits: [string, number | null, string | null, string | null][], more: object = {}) => ({
  key,
  provider: "acme",
  providerLabel: "Acme",
  plan: null,
  status: "ok" as const,
  readAt: "2026-12-30T14:00:00Z",
  limits: limits.map(([label, usedPercent, startsAt, resetsAt]) => ({ id: label, label, usedPercent, startsAt, resetsAt })),
  ...more,
});

describe("plan limits", () => {
  it("leaves a missing reading unknown rather than 0 percent, and works out time passed only with both ends", () => {
    const [p] = limitProviders(
      [
        entry("1", [
          ["Weekly", null, null, null],
          ["Daily", 25, "2026-12-30T00:00:00Z", "2026-12-31T00:00:00Z"],
        ]),
      ],
      NOW,
    );
    assert.deepEqual(
      p!.limits.map((l) => [l.label, l.used, l.passed]),
      [
        ["Daily", 25, 62.5],
        ["Weekly", null, null],
      ],
    );
  });

  it("puts the fullest provider first, numbers a second account and marks unavailable or empty readings", () => {
    const list = limitProviders(
      [
        entry("1", [["Weekly", 10, null, null]]),
        entry("2", [["Weekly", 95, null, null]]),
        entry("3", [["Weekly", 50, null, null]], { status: "unavailable", providerLabel: "Other Co" }),
        entry("4", [], { providerLabel: "Bare" }),
      ],
      NOW,
    );
    assert.deepEqual(
      list.map((p) => [p.name, p.unavailable, p.limits.length]),
      [
        ["Acme 2", false, 1],
        ["Acme", false, 1],
        ["Other Co", true, 0],
        ["Bare", true, 0],
      ],
    );
  });

  it("words a reset as when and how long, and says nothing once it has passed", () => {
    assert.deepEqual(resetText("2027-01-02T00:00:00Z", NOW, "UTC"), { at: "Sat 12 AM", left: "2d 9h" });
    assert.deepEqual(resetText("2027-01-10T00:00:00Z", NOW, "UTC"), { at: "10 Jan", left: "10d 9h" });
    assert.deepEqual(resetText("2026-12-30T15:40:00Z", NOW, "UTC"), { at: "Wed 3:40 PM", left: "40m" });
    assert.equal(resetText("2026-12-30T14:00:00Z", NOW, "UTC"), null);
  });
});

describe("usage system guard", () => {
  it("tracked files import no chats/jobs store or server code and name no /api route", () => {
    const consoleDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const files = spawnSync("git", ["ls-files", "src/systems/usage"], { cwd: consoleDir, encoding: "utf8" })
      .stdout.split("\n")
      .filter((f) => f && !f.endsWith(".test.ts"));
    assert.ok(files.length >= 5);
    const specifier = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;
    const apiLiteral = /(["'`])[^"'`\n]*\/api\/[^"'`\n]*\1/;
    for (const f of files) {
      const text = readFileSync(join(consoleDir, f), "utf8");
      for (const [, spec] of text.matchAll(specifier)) assert.doesNotMatch(spec!, /src\/server|store\/(chats|jobs)/, `${f} imports ${spec}`);
      // Import specifiers are checked above; a relative "../api/…" import is this system's own api folder, not a route.
      assert.doesNotMatch(text.replace(specifier, ""), apiLiteral, f);
    }
  });
});
