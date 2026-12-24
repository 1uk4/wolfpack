/** Seams: src/systems/loops model (cron words, countdown, status line, filter, runs text, run times) plus one fixture sanity check. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { listRuns } from "./api/loops-api.ts";
import {
  countdown,
  cronWords,
  filterLoops,
  formatWhen,
  historyRuns,
  runDuration,
  runsText,
  statusLine,
  subscribedDomains,
  type LoopItem,
  type Run,
} from "./model/loops-model.ts";
import { cronOccurrences, dayPercent, laneDots, nowStripLoops, progressFraction } from "./model/loops-today.ts";

const NOW = Date.parse("2026-12-24T08:00:00Z");

const run = (o: Partial<Run> & Pick<Run, "runId" | "status">): Run => ({ wolf: "atlas", ...o });
const loop = (id: string, o: { domain?: string; title?: string; assignee?: string; inMin?: number; enabled?: boolean; current?: Run }): LoopItem => ({
  id,
  domain: o.domain ?? "work",
  title: o.title ?? id,
  assignee: o.assignee ?? "atlas",
  scheduledFor: new Date(NOW + (o.inMin ?? 60) * 60_000).toISOString(),
  durationMinutes: 15,
  loop: { repeat: "0 8 * * *", whenBusy: "parallel", ifOffline: "retry", enabled: o.enabled ?? true },
  ...(o.current ? { current: o.current } : {}),
  runs7d: { ok: 0, failed: 0, skipped: 0 },
});

describe("loops model", () => {
  it("writes cron in words and falls back to the raw cron", () => {
    assert.deepEqual(
      ["0 8 * * 1-5", "0 2 * * *", "0 7-19/2 * * *", "0 */3 * * *", "0 9 * * 1", "*/15 * * * *", "5 4 1 * *", "30 */2 * * *", "15 7-19/2 * * *"].map(cronWords),
      ["Weekdays 08:00", "Daily 02:00", "Every 2h, 07–19", "Every 3h", "Mon 09:00", "Every 15m", "5 4 1 * *", "30 */2 * * *", "15 7-19/2 * * *"],
    );
  });

  it("counts down in the two largest units", () => {
    const at = (s: number) => countdown(NOW + s * 1000, NOW);
    assert.deepEqual([at(245), at(3 * 3600 + 12 * 60 + 9), at(2 * 86400 + 4 * 3600 + 5), at(0)], ["in 4m 05s", "in 3h 12m", "in 2d 4h", "now"]);
  });

  it("derives the status line from running, waiting and the next enabled loop", () => {
    const loops = [
      loop("a", { title: "Paused soon", inMin: 1, enabled: false }),
      loop("b", { title: "Inbox", inMin: 4, current: run({ runId: "r1", status: "running" }) }),
      loop("c", { inMin: 90, current: run({ runId: "r2", status: "waiting" }) }),
    ];
    assert.equal(statusLine(loops, NOW), "1 running · 1 waiting · next: Inbox in 4m");
    assert.equal(statusLine([], NOW), "Nothing scheduled");
  });

  it("filters by domain, enabled and search over title and wolf", () => {
    const loops = [
      loop("l-jobs", { domain: "personal", title: "Morning job boards", assignee: "atlas" }),
      loop("l-inbox", { domain: "personal", title: "Inbox triage", assignee: "atlas", enabled: false }),
      loop("l-users", { domain: "work", title: "User digest", assignee: "nova" }),
    ];
    const f = (o: Partial<Parameters<typeof filterLoops>[1]>) => filterLoops(loops, { domain: null, enabledOnly: false, search: "", ...o }).map((l) => l.id);
    assert.deepEqual(f({ domain: "personal" }), ["l-jobs", "l-inbox"]);
    assert.deepEqual(f({ enabledOnly: true }), ["l-jobs", "l-users"]);
    assert.deepEqual(f({ search: "NOVA" }), ["l-users"]);
    assert.deepEqual(f({ search: "inbox" }), ["l-inbox"]);
  });

  it("shows skipped runs only when there are some", () => {
    assert.equal(runsText({ ok: 12, failed: 1, skipped: 0 }), "12 ok · 1 failed");
    assert.equal(runsText({ ok: 12, failed: 1, skipped: 2 }), "12 ok · 1 failed · 2 skipped");
  });

  it("times a run: finished duration, elapsed while running, a dash otherwise", () => {
    const started = "2026-12-24T07:55:00Z";
    assert.equal(runDuration(run({ runId: "a", status: "ok", startedAt: started, endedAt: "2026-12-24T07:58:05Z" }), NOW), "3m 05s");
    assert.equal(runDuration(run({ runId: "b", status: "running", startedAt: started }), NOW), "5m so far");
    assert.equal(runDuration(run({ runId: "c", status: "skipped", startedAt: started, endedAt: started }), NOW), "—");
    assert.equal(runDuration(run({ runId: "d", status: "waiting", startedAt: started }), NOW), "—");
    assert.equal(runDuration(run({ runId: "e", status: "failed" }), NOW), "—");
  });

  it("formats a time as Today or a day label in the given time zone", () => {
    assert.equal(formatWhen("2026-12-24T06:30:00Z", NOW, "UTC"), "Today 06:30");
    assert.equal(formatWhen("2026-12-23T06:30:00Z", NOW, "UTC"), "Wed 23 Dec 06:30");
    // 23:30Z the day before is already "today" in Tokyo, and the wall time moves with the zone.
    assert.equal(formatWhen("2026-12-23T23:30:00Z", NOW, "Asia/Tokyo"), "Today 08:30");
  });

  it("puts the running run on top of the finished ones without duplicating it", () => {
    const done = [run({ runId: "r2", status: "ok" }), run({ runId: "r1", status: "failed" })];
    const running = run({ runId: "r3", status: "running" });
    assert.deepEqual(
      historyRuns(running, done).map((r) => r.runId),
      ["r3", "r2", "r1"],
    );
    assert.deepEqual(
      historyRuns(run({ runId: "r2", status: "running" }), done).map((r) => r.runId),
      ["r2", "r1"],
    );
    assert.deepEqual(
      historyRuns(run({ runId: "w", status: "waiting" }), done).map((r) => r.runId),
      ["r2", "r1"],
    );
  });
});

describe("fixture check", () => {
  it("mock history has 5 distinct past runs per loop", async () => {
    const runs = await listRuns("l-inbox", 5, NOW);
    assert.equal(new Set(runs.map((r) => r.runId)).size, 5);
    assert.ok(runs.every((r) => !r.startedAt || Date.parse(r.startedAt) < NOW));
  });
});

describe("subscribedDomains", () => {
  it("lists distinct sorted domains of live wolves, skipping retired ones, across shapes", () => {
    assert.deepEqual(
      subscribedDomains({
        wolves: {
          a: { status: "active", roles: { work: "contributor", personal: "librarian" } },
          b: { status: "active", domains: ["work", "ops"] },
          c: { status: "retired", roles: { gone: "contributor" } },
        },
        subscriptions: [
          { wolf: "c", domain: "gone2" },
          { wolf: "a", domain: "extra" },
        ],
      }),
      ["extra", "ops", "personal", "work"],
    );
    assert.deepEqual(subscribedDomains(undefined), []);
  });
});

describe("loops today model", () => {
  const T = "2026-12-24T00:00:00Z";
  it("expands cron occurrences in the time zone", () => {
    const from = Date.parse(T);
    const to = from + 86_400_000;
    const at = (c: string, tz = "UTC") => cronOccurrences(c, from, to, tz).map((t) => new Date(t).toISOString().slice(11, 16));
    assert.deepEqual(at("0 7-19/2 * * *").slice(0, 3), ["07:00", "09:00", "11:00"]);
    assert.deepEqual(at("30 8,17 * * 4"), ["08:30", "17:30"]);
    assert.deepEqual(at("0 8 * * 1-5", "Asia/Tokyo"), ["23:00"]); // Thu 08:00 JST = Wed 23:00Z, inside the window
    assert.equal(at("0 8 * * 0").length, 0); // Thursday is not Sunday
    assert.equal(at("*/15 * * * *").length, 96);
    assert.deepEqual(at("bogus"), []);
  });
  it("places times as a percent of the local day", () => {
    const now = Date.parse("2026-12-24T12:00:00Z");
    assert.equal(dayPercent(Date.parse("2026-12-24T06:00:00Z"), now, "UTC"), 25);
    assert.equal(dayPercent(Date.parse("2026-12-24T06:00:00Z"), now, "Asia/Tokyo"), 62.5); // 15:00 JST
  });
  it("selects Now cards running first, then waiting, and computes progress", () => {
    const l = (id: string, s?: Run["status"]) =>
      loop(id, s ? { current: run({ runId: id, status: s, startedAt: new Date(NOW - 5 * 60_000).toISOString() }) } : {});
    assert.deepEqual(
      nowStripLoops([l("a", "waiting"), l("b"), l("c", "running"), l("d", "ok")]).map((x) => x.id),
      ["c", "a"],
    );
    assert.equal(progressFraction(run({ runId: "r", status: "running", startedAt: new Date(NOW - 5 * 60_000).toISOString() }), 15, NOW), 1 / 3);
  });
  it("draws past runs and only upcoming cron slots as dots", () => {
    const l = loop("x", {});
    const past = run({ runId: "p", status: "ok", startedAt: "2026-12-24T07:00:00Z" });
    const dots = laneDots({ ...l, loop: { ...l.loop, repeat: "0 7,9 * * *" } }, [past], Date.parse("2026-12-24T08:00:00Z"), "UTC");
    assert.deepEqual(
      dots.map((d) => [d.status, new Date(d.at).toISOString().slice(11, 16)]),
      [
        ["ok", "07:00"],
        ["scheduled", "09:00"],
      ],
    );
  });
});
