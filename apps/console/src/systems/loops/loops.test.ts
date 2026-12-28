/** Seams: src/systems/loops model (cron words, countdown, status line, filter, runs text, run times) the wire mapping and time-zone formatting. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  countdown,
  cronWords,
  filterLoops,
  dayKey,
  formatWhen,
  historyRuns,
  runDuration,
  runsText,
  statusLine,
  loopDomains,
  type LoopItem,
  type Run,
} from "./model/loops-model.ts";
import { mapLoop, mapRun } from "./model/loops-wire.ts";
import { axisTicks, cronOccurrences, dayBounds, dayPercent, laneDots, nowStripLoops, progressFraction, zoneLabel } from "./model/loops-today.ts";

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
    assert.equal(formatWhen("2026-12-24T16:30:00Z", NOW, "America/Los_Angeles"), "Today 08:30");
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

describe("loopDomains", () => {
  it("lists the distinct domains that have a loop, sorted", () => {
    assert.deepEqual(
      loopDomains([loop("a", { domain: "work" }), loop("b", { domain: "personal" }), loop("c", { domain: "work" }), loop("d", { domain: "ops" })]),
      ["ops", "personal", "work"],
    );
    assert.deepEqual(loopDomains([]), []);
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
    assert.deepEqual(at("0 8 * * *", "America/Los_Angeles"), ["16:00"]); // 08:00 PST, UTC-8
    assert.deepEqual(at("0 8 * * 1-5", "Asia/Tokyo"), ["23:00"]); // Thu 08:00 JST = Wed 23:00Z, inside the window
    assert.equal(at("0 8 * * 0").length, 0); // Thursday is not Sunday
    assert.equal(at("*/15 * * * *").length, 96);
    assert.deepEqual(at("bogus"), []);
  });
  it("places times as a percent of the local day", () => {
    const now = Date.parse("2026-12-24T12:00:00Z");
    assert.equal(dayPercent(Date.parse("2026-12-24T06:00:00Z"), dayBounds(now, "UTC")), 25);
    assert.equal(dayPercent(Date.parse("2026-12-24T06:00:00Z"), dayBounds(now, "Asia/Tokyo")), 62.5); // 15:00 JST
    assert.equal(dayPercent(Date.parse("2026-12-24T00:30:00Z"), dayBounds(now, "Asia/Kolkata")), 25); // 06:00 IST; the day starts at 18:30Z
  });
  const iso = (t: number) => new Date(t).toISOString().slice(0, 19) + "Z";
  const win = (c: string, from: string, to: string, tz = "UTC") => cronOccurrences(c, Date.parse(from), Date.parse(to), tz).map(iso);
  it("fires on Sunday for day-of-week 7 and keeps step starts and ranges", () => {
    assert.deepEqual(win("0 8 * * 7", "2026-12-24T00:00:00Z", "2026-12-28T00:00:00Z"), ["2026-12-27T08:00:00Z"]);
    assert.deepEqual(win("*/15 * * * *", "2026-12-24T08:07:00Z", "2026-12-24T09:00:00Z"), [
      "2026-12-24T08:15:00Z",
      "2026-12-24T08:30:00Z",
      "2026-12-24T08:45:00Z",
    ]);
    assert.deepEqual(
      win("0 7-19/6 * * *", "2026-12-24T00:00:00Z", "2026-12-25T00:00:00Z").map((t) => t.slice(11, 16)),
      ["07:00", "13:00", "19:00"],
    );
  });
  it("fires on the day of month OR the weekday when both are restricted", () => {
    assert.deepEqual(win("0 8 1 * 4", "2026-12-01T00:00:00Z", "2026-12-08T00:00:00Z"), ["2026-12-01T08:00:00Z", "2026-12-03T08:00:00Z"]);
  });
  it("honours the month and a from that is not on a minute", () => {
    assert.deepEqual(win("0 8 * 6 *", "2026-05-31T00:00:00Z", "2026-06-02T00:00:00Z"), ["2026-06-01T08:00:00Z"]);
    assert.deepEqual(win("* * * * *", "2026-12-24T08:00:30Z", "2026-12-24T08:03:00Z"), ["2026-12-24T08:01:00Z", "2026-12-24T08:02:00Z"]);
  });
  it("gives no occurrences for invalid fields", () => {
    const day = ["2026-12-24T00:00:00Z", "2026-12-25T00:00:00Z"] as const;
    assert.deepEqual(
      [win("60 * * * *", ...day), win("0 24 * * *", ...day), win("*/0 * * * *", ...day), win("0 61 * * *", ...day), win("* * *", ...day)],
      [[], [], [], [], []],
    );
  });
  it("handles DST days: 23h in spring, 25h in autumn, cron on local time", () => {
    const la = "America/Los_Angeles";
    const spring = dayBounds(Date.parse("2026-03-08T20:00:00Z"), la);
    assert.deepEqual([iso(spring.start), iso(spring.end)], ["2026-03-08T08:00:00Z", "2026-03-09T07:00:00Z"]);
    assert.deepEqual(win("0 8 * * *", iso(spring.start), iso(spring.end), la), ["2026-03-08T15:00:00Z"]); // 08:00 PDT
    assert.equal(dayPercent(Date.parse("2026-03-08T19:30:00Z"), spring), 50);
    const winter = dayBounds(Date.parse("2026-12-24T16:00:00Z"), la);
    assert.deepEqual([iso(winter.start), iso(winter.end)], ["2026-12-24T08:00:00Z", "2026-12-25T08:00:00Z"]);
    const autumn = dayBounds(Date.parse("2026-11-01T20:00:00Z"), la);
    assert.deepEqual([iso(autumn.start), iso(autumn.end)], ["2026-11-01T07:00:00Z", "2026-11-02T08:00:00Z"]);
    assert.deepEqual(win("0 8 * * *", iso(autumn.start), iso(autumn.end), la), ["2026-11-01T16:00:00Z"]); // 08:00 PST
  });
  it("works in a half-hour zone", () => {
    const d = dayBounds(Date.parse("2026-12-24T12:00:00Z"), "Asia/Kolkata");
    assert.deepEqual([iso(d.start), iso(d.end)], ["2026-12-23T18:30:00Z", "2026-12-24T18:30:00Z"]);
    assert.deepEqual(win("30 6 * * *", iso(d.start), iso(d.end), "Asia/Kolkata"), ["2026-12-24T01:00:00Z"]);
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
    const dots = laneDots(
      { ...l, loop: { ...l.loop, repeat: "0 7,9 * * *" } },
      [past],
      Date.parse("2026-12-24T08:00:00Z"),
      dayBounds(Date.parse("2026-12-24T08:00:00Z"), "UTC"),
      "UTC",
    );
    assert.deepEqual(
      dots.map((d) => [d.status, new Date(d.at).toISOString().slice(11, 16)]),
      [
        ["ok", "07:00"],
        ["scheduled", "09:00"],
      ],
    );
  });
  it("draws no scheduled dots for a disabled loop", () => {
    const l = loop("x", { enabled: false });
    const past = run({ runId: "p", status: "failed", startedAt: "2026-12-24T07:00:00Z" });
    const now = Date.parse("2026-12-24T08:00:00Z");
    const dots = laneDots({ ...l, loop: { ...l.loop, repeat: "0 7,9 * * *" } }, [past], now, dayBounds(now, "UTC"), "UTC");
    assert.deepEqual(
      dots.map((d) => d.status),
      ["failed"],
    );
  });
  it("merges the current run once and hides a slot within 5 minutes of a run", () => {
    const now = Date.parse("2026-12-24T10:59:30Z");
    const cur = run({ runId: "c", status: "running", startedAt: "2026-12-24T10:58:00Z" });
    const l = loop("x", { current: cur });
    const lp = { ...l, loop: { ...l.loop, repeat: "0 11,13 * * *" } };
    const day = dayBounds(now, "UTC");
    const expected = [
      ["running", "10:58"],
      ["scheduled", "13:00"],
    ];
    for (const runs of [[], [cur]]) {
      assert.deepEqual(
        laneDots(lp, runs, now, day, "UTC").map((d) => [d.status, new Date(d.at).toISOString().slice(11, 16)]),
        expected,
      );
    }
  });
});

describe("wire mapping", () => {
  it("keeps the model a run used and the pick it fell back from", () => {
    const run = mapRun({
      runId: "r1",
      wolf: "atlas",
      status: "ok",
      model: { provider: "anthropic", id: "mid-1" },
      fallbackFrom: { provider: "anthropic", id: "big-1" },
    });
    assert.deepEqual(run.model, { provider: "anthropic", id: "mid-1" });
    assert.deepEqual(run.fallbackFrom, { provider: "anthropic", id: "big-1" });
  });

  it("maps a GET /v1/loops item: cap, next run, prompt, last run as a finished run, current run", () => {
    const item = mapLoop({
      id: "work-x",
      title: "Digest",
      domain: "personal",
      wolf: "atlas",
      loop: {
        repeat: "0 8 * * 1-5",
        whenBusy: "wait",
        ifOffline: "skip",
        enabled: true,
        dropAfterMinutes: 30,
        lastRun: { at: "2026-12-24T07:00:00Z", status: "failed", summary: "boom" },
      },
      capMinutes: 20,
      prompt: "Do it",
      nextRunAt: "2026-12-25T08:00:00-08:00",
      current: { runId: "r1", wolf: "atlas", status: "running", startedAt: "2026-12-24T08:00:00Z", threadId: "t1" },
      runs7d: { ok: 3, failed: 1, skipped: 0 },
    });
    assert.equal(item.durationMinutes, 20);
    assert.equal(item.scheduledFor, "2026-12-25T08:00:00-08:00");
    assert.equal(item.prompt, "Do it");
    assert.deepEqual(item.loop.lastRun, { runId: "~last:work-x", wolf: "atlas", status: "failed", endedAt: "2026-12-24T07:00:00Z", summary: "boom" });
    assert.deepEqual(item.current, { runId: "r1", wolf: "atlas", status: "running", startedAt: "2026-12-24T08:00:00Z", threadId: "t1" });
  });

  it("leaves the next run out when none is scheduled and the wolf empty when unassigned", () => {
    const item = mapLoop({
      id: "work-y",
      title: "T",
      domain: "d",
      wolf: null,
      loop: { repeat: "0 8 * * *", whenBusy: "wait", ifOffline: "skip", enabled: false, lastRun: null },
      capMinutes: 15,
      prompt: "",
      nextRunAt: null,
      runs7d: { ok: 0, failed: 0, skipped: 0 },
    });
    assert.equal("scheduledFor" in item, false);
    assert.equal(item.assignee, undefined);
  });
});

describe("DST days in Europe/Berlin", () => {
  const berlin = "Europe/Berlin";
  it("spring-forward day has 23 hours and its axis follows the instants", () => {
    const d = dayBounds(Date.parse("2026-03-29T12:00:00Z"), berlin);
    assert.equal(new Date(d.start).toISOString(), "2026-03-28T23:00:00.000Z");
    assert.equal((d.end - d.start) / 3_600_000, 23);
    assert.deepEqual(
      axisTicks(d, berlin).map((t) => t.label),
      ["00", "04", "08", "12", "16", "20", "24"],
    );
    assert.equal(new Date(axisTicks(d, berlin)[2]!.at).toISOString(), "2026-03-29T06:00:00.000Z"); // 08:00 CEST
  });
  it("fall-back day has 25 hours", () => {
    const d = dayBounds(Date.parse("2026-10-25T12:00:00Z"), berlin);
    assert.equal(new Date(d.start).toISOString(), "2026-10-24T22:00:00.000Z");
    assert.equal((d.end - d.start) / 3_600_000, 25);
    assert.equal(new Date(axisTicks(d, berlin)[2]!.at).toISOString(), "2026-10-25T07:00:00.000Z"); // 08:00 CET
  });
  it("day key follows the zone's calendar day at local midnight and across the transition", () => {
    assert.equal(dayKey(Date.parse("2026-03-28T22:59:00Z"), berlin), "2026-03-28");
    assert.equal(dayKey(Date.parse("2026-03-28T23:00:00Z"), berlin), "2026-03-29"); // local midnight
    assert.equal(dayKey(Date.parse("2026-03-29T00:59:00Z"), berlin), "2026-03-29"); // 01:59 CET
    assert.equal(dayKey(Date.parse("2026-03-29T01:00:00Z"), berlin), "2026-03-29"); // 03:00 CEST, after the jump
    assert.equal(dayKey(Date.parse("2026-10-24T22:00:00Z"), berlin), "2026-10-25");
    assert.equal(dayKey(Date.parse("2026-10-25T00:30:00Z"), berlin), "2026-10-25"); // 02:30 CEST
    assert.equal(dayKey(Date.parse("2026-10-25T01:30:00Z"), berlin), "2026-10-25"); // 02:30 CET, repeated hour
    assert.equal(dayKey(Date.parse("2026-10-25T22:59:00Z"), berlin), "2026-10-25");
    assert.equal(dayKey(Date.parse("2026-10-25T23:00:00Z"), berlin), "2026-10-26");
  });
  const fires = (cron: string, from: string, hours: number) =>
    cronOccurrences(cron, Date.parse(from), Date.parse(from) + hours * 3_600_000, berlin).map((t) => new Date(t).toISOString().slice(5, 16));
  it("spring-forward: a time in the skipped hour fires once when the clocks jump, like the hub's scheduler", () => {
    assert.deepEqual(fires("30 2 * * *", "2026-03-28T12:00:00Z", 30), ["03-29T01:00"]); // 03:00 CEST
    assert.deepEqual(fires("0,30 2 * * *", "2026-03-28T12:00:00Z", 30), []); // several slots in the hour: none fire
    assert.deepEqual(fires("*/30 1-3 * * *", "2026-03-28T23:00:00Z", 6), ["03-29T00:00", "03-29T00:30", "03-29T01:00", "03-29T01:30"]);
  });
  it("fall-back: a once-a-day time in the repeated hour fires the first time only, other crons fire both passes", () => {
    assert.deepEqual(fires("30 2 * * *", "2026-10-24T12:00:00Z", 30), ["10-25T00:30"]);
    assert.deepEqual(fires("0,30 2 * * *", "2026-10-24T12:00:00Z", 30), ["10-25T00:00", "10-25T00:30", "10-25T01:00", "10-25T01:30"]);
    assert.equal(fires("0 * * * *", "2026-10-25T00:00:00Z", 4).join(), "10-25T00:00,10-25T01:00,10-25T02:00,10-25T03:00");
  });
});

describe("zoneLabel", () => {
  it("uses the generic short name, and UTC for UTC", () => {
    const winter = Date.UTC(2026, 11, 24, 12);
    assert.equal(zoneLabel("America/Los_Angeles", winter), "PT");
    assert.equal(zoneLabel("America/Los_Angeles", Date.UTC(2026, 6, 1)), "PT");
    assert.equal(zoneLabel("UTC", winter), "UTC");
  });
});
