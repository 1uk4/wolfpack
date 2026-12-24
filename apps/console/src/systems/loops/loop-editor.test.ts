/** Seams: the loop editor model (preset <-> cron, validation, summary, chips) and the mock store's saveLoop / runNow through listLoops. */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { listLoops, runNow, saveLoop, setEnabled } from "./api/loops-api.ts";
import { resetLoopStore } from "./api/loops-store.ts";
import { validateCron } from "./model/loops-today.ts";
import { describeLoop, loopChips, nextRunsPreview, parseCron, scheduleToCron, validateSettings, type Schedule } from "./model/loop-editor.ts";

const NOW = Date.parse("2026-12-24T07:00:00Z"); // a Thursday
const base = { repeat: "0 8 * * 1-5", whenBusy: "wait", ifOffline: "skip", durationMinutes: 15 } as const;

describe("loop editor model", () => {
  it("round-trips every preset through cron and sends unknown crons to custom", () => {
    const presets: [Schedule, string][] = [
      [{ kind: "daily", time: "08:05" }, "5 8 * * *"],
      [{ kind: "weekdays", time: "08:00" }, "0 8 * * 1-5"],
      [{ kind: "minutes", n: 15 }, "*/15 * * * *"],
      [{ kind: "hours", n: 3 }, "0 */3 * * *"],
      [{ kind: "hours", n: 2, from: 7, to: 19 }, "0 7-19/2 * * *"],
      [{ kind: "weekly", days: [1, 3], time: "09:30" }, "30 9 * * 1,3"],
    ];
    for (const [s, cron] of presets) {
      assert.equal(scheduleToCron(s), cron);
      assert.deepEqual(parseCron(cron), s);
    }
    assert.equal(scheduleToCron({ kind: "weekly", days: [5, 1, 3], time: "09:00" }), "0 9 * * 1,3,5");
    assert.deepEqual(parseCron("30 8 * * 1-5"), { kind: "weekdays", time: "08:30" });
    assert.equal(scheduleToCron(parseCron("30 8 * * 1-5")), "30 8 * * 1-5");
    assert.equal(scheduleToCron({ kind: "minutes", n: 0 }), "*/1 * * * *");
    assert.equal(scheduleToCron({ kind: "hours", n: 30 }), "0 */23 * * *");
    assert.deepEqual(parseCron("5 4 1 * *"), { kind: "custom", cron: "5 4 1 * *" });
    assert.deepEqual(parseCron("30 */2 * * *"), { kind: "custom", cron: "30 */2 * * *" });
  });

  it("validates cron, cap and drop bounds, and disables save when unchanged", () => {
    assert.equal(validateSettings(base, base, NOW).valid, true);
    assert.equal(validateSettings(base, base, NOW).changed, false);
    assert.equal(validateSettings({ ...base, durationMinutes: 5 }, base, NOW).changed, true);
    assert.equal(validateSettings({ ...base, repeat: "0 9 1 * *" }, base, NOW).problems.cron, undefined);
    assert.equal(validateCron("0 9 1 * *"), true);
    assert.equal(validateCron("*/0 * * * *"), false);
    assert.equal(validateCron("0 25 * * *"), false);
    assert.equal(validateCron("0 9 5-2 * *"), false);
    assert.ok(validateSettings({ ...base, repeat: "nonsense" }, base, NOW).problems.cron);
    assert.ok(validateSettings({ ...base, durationMinutes: 0 }, base, NOW).problems.cap);
    assert.ok(validateSettings({ ...base, durationMinutes: 241 }, base, NOW).problems.cap);
    assert.ok(validateSettings({ ...base, dropAfterMinutes: 0 }, base, NOW).problems.drop);
  });

  it("writes one plain sentence and the settings chips", () => {
    assert.equal(
      describeLoop({ ...base, dropAfterMinutes: 30 }, "wolfy"),
      "Runs weekdays at 08:00 on wolfy; if wolfy is busy it waits, if wolfy is offline it skips the run, and it drops the run after 30 min. Each run stops after 15 min.",
    );
    const chips = loopChips({
      id: "x",
      domain: "work",
      title: "T",
      assignee: "wolfy",
      scheduledFor: "",
      durationMinutes: 15,
      loop: { repeat: "0 8 * * 1-5", whenBusy: "parallel", ifOffline: "retry", enabled: true, dropAfterMinutes: 30 },
      runs7d: { ok: 0, failed: 0, skipped: 0 },
    });
    assert.deepEqual(chips, ["Weekdays 08:00", "wolfy", "work", "15 min cap", "runs in parallel", "retries if offline", "drops after 30 min"]);
  });

  it("previews the next runs in the zone", () => {
    assert.equal(nextRunsPreview("0 8 * * 1-5", NOW, "UTC"), "Thu 08:00, Fri 08:00, Mon 08:00");
  });
});

describe("mock loop store", () => {
  beforeEach(resetLoopStore);
  it("saveLoop edits a loop and adds a work item as a loop; runNow marks it running", async () => {
    await saveLoop("l-db", { loop: { repeat: "0 3 * * *", whenBusy: "wait", ifOffline: "skip", dropAfterMinutes: 20 }, durationMinutes: 30 });
    await saveLoop(
      "work-x",
      { loop: { repeat: "0 9 * * 1-5", whenBusy: "wait", ifOffline: "skip" }, durationMinutes: 15 },
      { title: "New one", domain: "personal", assignee: "wolfy" },
    );
    await runNow("l-jobs", "wolfy");
    const all = await listLoops(NOW);
    const db = all.find((l) => l.id === "l-db")!;
    assert.deepEqual([db.loop.repeat, db.loop.dropAfterMinutes, db.durationMinutes], ["0 3 * * *", 20, 30]);
    assert.equal(all.find((l) => l.id === "work-x")?.title, "New one");
    assert.equal(all.find((l) => l.id === "l-jobs")?.current?.status, "running");
  });

  it("clearing drop-after removes it, and pausing reads back through the list", async () => {
    await saveLoop("l-db", { loop: { repeat: "0 3 * * *", whenBusy: "wait", ifOffline: "skip", dropAfterMinutes: 20 }, durationMinutes: 30 });
    await saveLoop("l-db", { loop: { repeat: "0 3 * * *", whenBusy: "wait", ifOffline: "skip" }, durationMinutes: 30 });
    await setEnabled("l-db", false);
    const db = (await listLoops(NOW)).find((l) => l.id === "l-db")!;
    assert.equal(db.loop.dropAfterMinutes, undefined);
    assert.equal(db.loop.enabled, false);
  });
});
