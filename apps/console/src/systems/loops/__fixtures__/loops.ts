// Mock loops until the engine's GET /v1/loops merges. Times are relative to "now" so countdowns stay live.
import type { LoopItem, Run } from "../model";

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

function run(
  now: number,
  id: string,
  status: Run["status"],
  agoMin: number,
  durMin: number,
  wolf: string,
  summary: string,
  thread = true,
): Run {
  const startedAt = now - agoMin * MIN;
  return {
    runId: id,
    wolf,
    status,
    ...(thread ? { threadId: `thr-${id}` } : {}),
    startedAt: iso(startedAt),
    ...(status === "running" || status === "waiting"
      ? {}
      : { endedAt: iso(startedAt + durMin * MIN) }),
    summary,
  };
}

export function fixtureLoops(now: number): LoopItem[] {
  const base = (
    id: string,
    domain: string,
    title: string,
    assignee: string,
    repeat: string,
    nextMin: number,
    extra: Partial<LoopItem>,
  ): LoopItem => ({
    id,
    domain,
    title,
    assignee,
    scheduledFor: iso(now + nextMin * MIN),
    durationMinutes: 15,
    loop: { repeat, whenBusy: "parallel", ifOffline: "retry", enabled: true },
    runs7d: { ok: 0, failed: 0, skipped: 0 },
    ...extra,
  });
  const l1 = run(
    now,
    "r1",
    "ok",
    1440 - 5,
    3.7,
    "hal",
    "Reviewed 4 boards, 7 new matches",
  );
  const l2 = run(
    now,
    "r2",
    "failed",
    60,
    1,
    "hal",
    "Mail API timeout after 60s",
  );
  const l3 = run(now, "r3", "skipped", 1300, 0, "bear", "Skipped: wolf busy");
  return [
    base(
      "l-jobs",
      "personal",
      "Morning job boards",
      "hal",
      "0 8 * * 1-5",
      4.1,
      {
        loop: {
          repeat: "0 8 * * 1-5",
          whenBusy: "parallel",
          ifOffline: "retry",
          enabled: true,
          lastRun: l1,
        },
        runs7d: { ok: 12, failed: 1, skipped: 0 },
      },
    ),
    base("l-inbox", "personal", "Inbox triage", "hal", "0 7-19/2 * * *", 192, {
      loop: {
        repeat: "0 7-19/2 * * *",
        whenBusy: "parallel",
        ifOffline: "retry",
        enabled: true,
        lastRun: l2,
      },
      current: run(now, "r2b", "running", 2, 0, "hal", "Filing newsletters…"),
      runs7d: { ok: 41, failed: 3, skipped: 1 },
    }),
    base("l-db", "wolfpack", "Nightly DB check", "bear", "0 2 * * *", 1080, {
      loop: {
        repeat: "0 2 * * *",
        whenBusy: "wait",
        ifOffline: "skip",
        enabled: true,
        lastRun: l3,
      },
      current: {
        runId: "r3b",
        wolf: "bear",
        status: "waiting",
        reason: "busy",
        dropsAt: iso(now + 12 * MIN),
        summary: "Waiting for bear",
      },
      runs7d: { ok: 6, failed: 0, skipped: 1 },
    }),
    base("l-users", "wolfpack", "New users report", "1uk4", "0 17 * * *", 0, {
      loop: {
        repeat: "0 17 * * *",
        whenBusy: "parallel",
        ifOffline: "skip",
        enabled: false,
        lastRun: run(
          now,
          "r4",
          "ok",
          1500,
          1.3,
          "1uk4",
          "12 signups, 0 flagged",
        ),
      },
      runs7d: { ok: 7, failed: 0, skipped: 0 },
    }),
    base(
      "l-deps",
      "wolfpack",
      "Weekly dependency audit",
      "1uk4",
      "0 9 * * 1",
      4 * 1440 + 200,
      {
        loop: {
          repeat: "0 9 * * 1",
          whenBusy: "parallel",
          ifOffline: "retry",
          enabled: true,
          lastRun: run(
            now,
            "r5",
            "ok",
            3 * 1440,
            8.7,
            "1uk4",
            "5 outdated, 1 high-severity advisory",
          ),
        },
        runs7d: { ok: 1, failed: 0, skipped: 0 },
      },
    ),
  ];
}

export function fixtureRuns(loopId: string, now: number, limit: number): Run[] {
  const outcomes: [Run["status"], string][] = [
    ["ok", "Reviewed 4 boards, 7 new matches"],
    ["ok", "Reviewed 4 boards, 3 new matches"],
    ["failed", "LinkedIn login expired"],
    ["ok", "Reviewed 4 boards, 5 new matches"],
    ["skipped", "Wolf offline, retry window passed"],
    ["ok", "Reviewed 3 boards, 2 new matches"],
  ];
  return outcomes.slice(0, limit).map(([status, summary], i) => ({
    ...run(
      now,
      `${loopId}-${i}`,
      status,
      (i + 1) * 1440 - 5,
      3 + i,
      "hal",
      summary,
      status !== "skipped",
    ),
  }));
}
