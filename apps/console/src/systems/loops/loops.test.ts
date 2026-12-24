/** Seams: src/systems/loops model (cron words, countdown, status line, filter, runs text) and the api's fixture-backed list. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { listLoops, listRuns } from "./api/loops-api.ts";
import { countdown, cronWords, filterLoops, historyRuns, runsText, statusLine, subscribedDomains } from "./model/loops-model.ts";

const NOW = Date.parse("2026-12-24T08:00:00Z");

describe("loops model", () => {
  it("writes cron in words and falls back to the raw cron", () => {
    assert.deepEqual(["0 8 * * 1-5", "0 2 * * *", "0 7-19/2 * * *", "0 9 * * 1", "*/15 * * * *", "5 4 1 * *"].map(cronWords), [
      "Weekdays 08:00",
      "Daily 02:00",
      "Every 2h, 07–19",
      "Mon 09:00",
      "Every 15m",
      "5 4 1 * *",
    ]);
  });

  it("counts down in the two largest units", () => {
    const at = (s: number) => countdown(NOW + s * 1000, NOW);
    assert.deepEqual([at(245), at(3 * 3600 + 12 * 60 + 9), at(2 * 86400 + 4 * 3600 + 5), at(0)], ["in 4m 05s", "in 3h 12m", "in 2d 4h", "now"]);
  });

  it("derives the status line from running, waiting and the next enabled loop", async () => {
    const loops = await listLoops({}, NOW);
    assert.equal(statusLine(loops, NOW), "1 running · 1 waiting · next: Morning job boards in 4m");
    assert.equal(statusLine([], NOW), "Nothing scheduled");
  });

  it("filters by domain, enabled and search over title and wolf", async () => {
    const loops = await listLoops({}, NOW);
    const f = (o: Partial<Parameters<typeof filterLoops>[1]>) =>
      filterLoops(loops, {
        domain: null,
        enabledOnly: false,
        search: "",
        ...o,
      }).map((l) => l.id);
    assert.deepEqual(f({ domain: "personal" }), ["l-jobs", "l-inbox"]);
    assert.equal(f({ enabledOnly: true }).includes("l-users"), false);
    assert.deepEqual(f({ search: "NOVA" }), ["l-users", "l-deps"]);
    assert.deepEqual(f({ search: "inbox" }), ["l-inbox"]);
  });

  it("shows skipped runs only when there are some", () => {
    assert.equal(runsText({ ok: 12, failed: 1, skipped: 0 }), "12 ok · 1 failed");
    assert.equal(runsText({ ok: 12, failed: 1, skipped: 2 }), "12 ok · 1 failed · 2 skipped");
  });
});

describe("loop runs", () => {
  it("keeps the last finished run apart from the current one and puts the running run on top of 5 finished", async () => {
    const loops = await listLoops({}, NOW);
    const inbox = loops.find((l) => l.id === "l-inbox")!;
    assert.equal(inbox.current?.status, "running");
    assert.equal(inbox.loop.lastRun?.status, "ok");
    const finished = await listRuns("l-inbox", 5, NOW);
    const h = historyRuns(inbox.current, finished);
    assert.deepEqual(
      h.map((r) => r.status),
      ["running", ...finished.map((r) => r.status)],
    );
    assert.equal(finished.length, 5);
    const early = await listRuns("l-inbox", 5, Date.parse("2026-12-24T03:00:00"));
    assert.equal(new Set(early.map((r) => r.startedAt)).size, 5);
    assert.equal(historyRuns(loops.find((l) => l.id === "l-db")!.current, finished).length, 5);
  });
});

describe("subscribedDomains", () => {
  it("lists distinct sorted domains of live wolves, skipping retired ones, across shapes", () => {
    assert.deepEqual(
      subscribedDomains({
        wolves: {
          a: {
            status: "active",
            roles: { work: "contributor", personal: "librarian" },
          },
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
