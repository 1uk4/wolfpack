// wolfpack-test: no-cache
/** Seams: src/systems/usage model (ranges, grouping, add-up, limits) and the system's import guard. The rendered page is usage-view.test.tsx. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import {
  allWeeks,
  distinctColors,
  limitProviders,
  stateOf,
  modelRows,
  monthDays,
  projectRows,
  rangeOf,
  resetText,
  threadGroups,
  tokenSplit,
  tokensOf,
  tokenText,
  weekDays,
  wolfRows,
} from "./model/usage-model.ts";
import { queries } from "./service.ts";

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

describe("usage in tokens", () => {
  it("shortens to k, M and B without ever printing a thousand of the smaller unit", () => {
    assert.deepEqual([999, 999_949, 999_950, 1e6, 999.95e6, 1e9, 9730.4e6, 999.6].map(tokenText), [
      "999",
      "999.9k",
      "1.0M",
      "1.0M",
      "1.0B",
      "1.0B",
      "9.7B",
      "1.0k",
    ]);
  });

  const dear = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
  const lean = { input: 10, output: 20, cacheRead: 300, cacheWrite: 40 };
  const pair = [g("dear", 9, dear), g("lean", 1, lean)];

  it("ranks wolves, projects and models by tokens, which cost ranks the other way", () => {
    assert.deepEqual(
      wolfRows(pair, tokensOf).map((r) => [r.name, r.value]),
      [
        ["lean", 370],
        ["dear", 10],
      ],
    );
    assert.equal(wolfRows(pair)[0]!.name, "dear");
    assert.deepEqual(
      projectRows(pair, tokensOf).rows.map((r) => r.key),
      ["lean", "dear"],
    );
    assert.equal(projectRows(pair, tokensOf).scale, 462.5);
    assert.deepEqual(
      modelRows(pair, tokensOf).map((r) => r.name),
      ["lean", "dear"],
    );
  });

  it("shares threads by tokens", () => {
    assert.deepEqual(
      threadGroups([g("chat", 9, dear), g("subagent", 1, { ...dear, cacheRead: 23 })], tokensOf).map((t) => [t.id, t.value, t.share]),
      [
        ["main", 10, 0.25],
        ["sub", 30, 0.75],
        ["memory", 0, 0],
      ],
    );
  });

  it("totals days, weeks and ranges as input, output, cache read and cache write, split into those four", () => {
    const days = [g("2026-12-01", 1, dear), g("2026-12-28", 1, dear), g("2026-12-30", 1, lean)];
    assert.equal(rangeOf("week", days, NOW, tokensOf).value, 380);
    assert.equal(rangeOf("month", days, NOW, tokensOf).value, 390);
    assert.equal(weekDays(days, NOW, tokensOf)[0]!.value, 10);
    assert.equal(monthDays(days, NOW, tokensOf).days[29]!.value, 370);
    assert.equal(allWeeks(days, NOW, tokensOf).at(-1)!.value, 380);
    assert.deepEqual(
      tokenSplit("week", days, NOW).map((p) => [p.label, p.value]),
      [
        ["Input", 11],
        ["Output", 22],
        ["Cache read", 303],
        ["Cache write", 44],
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

  it("says Just reset only for a limit the hub marked as reset, not for one that never had a value", () => {
    const reset = { id: "week", label: "Week", usedPercent: null, startsAt: null, resetsAt: null, justReset: true };
    const never = { id: "day", label: "Day", usedPercent: null, startsAt: null, resetsAt: null };
    const [p] = limitProviders([entry("1", [], { limits: [reset, never] })], NOW);
    assert.deepEqual(
      p!.limits.map((l) => [l.label, stateOf(l.used, l.justReset).word]),
      [
        ["Week", "Just reset"],
        ["Day", "Not available"],
      ],
    );
  });

  it("asks again every minute for five minutes after a reset, then every five minutes", () => {
    mock.timers.enable({ apis: ["Date"], now: NOW });
    const blank = { id: "week", label: "Week", usedPercent: null, startsAt: null, resetsAt: null, justReset: true, resetAt: NOW.toISOString() };
    const pollMs = () => queries.limits({} as never).pollMs!({ entries: [entry("poll", [], { limits: [blank] })] });
    assert.equal(pollMs(), 60_000);
    mock.timers.setTime(NOW.getTime() + 4 * 60_000);
    assert.equal(pollMs(), 60_000);
    mock.timers.setTime(NOW.getTime() + 5 * 60_000);
    assert.equal(pollMs(), 300_000);
    mock.timers.reset();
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
