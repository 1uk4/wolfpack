import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sentRun } from "../update-sent";
import { pendingCount, runState, updateAllLabel, UPDATE_RUN_TIMEOUT_MS, updateTargets } from "./update-all.ts";

const row = (machine: string, name: string, available: string | null, commands: string[] = ["update.run"], state = "idle") => ({
  machine,
  name,
  available,
  commands,
  state,
});
const machines = [
  { id: "mac", link: "online" },
  { id: "sfo", link: "online" },
  { id: "gone", link: "offline" },
];

describe("Update everything", () => {
  it("counts only pending updates on machines Update everything acts on (offline and installing ones excluded)", () => {
    const rows = [row("mac", "console", "0.1.23"), row("mac", "workerd", null), row("sfo", "hubd", "0.1.25"), row("gone", "workerd", "4")];
    assert.equal(pendingCount(machines, rows), 2);
  });
  it("reports a machine's run as queued, running, done or failed, and a stuck running one as failed after the timeout", () => {
    const behind = [{ available: "2", state: "idle" }];
    const clean = [{ available: null, state: "idle" }];
    assert.equal(runState("pending", behind, 0), "queued");
    assert.equal(runState("sent", [{ available: "2", state: "installing" }], 1000), "running");
    assert.equal(runState("sent", clean, 1000), "done");
    assert.equal(runState("error", clean, 0), "failed");
    assert.equal(runState("sent", [{ available: null, state: "failed" }], 0), "failed");
    assert.equal(runState("sent", behind, UPDATE_RUN_TIMEOUT_MS - 1), "running");
    assert.equal(runState("sent", behind, UPDATE_RUN_TIMEOUT_MS + 1), "failed");
  });
  it("targets each online machine with pending updates once, skipping offline, installing and command-less ones", () => {
    const rows = [
      row("mac", "console", "1"),
      row("mac", "workerd", "2"),
      row("sfo", "hubd", "3", [], "idle"),
      row("gone", "workerd", "4"),
      row("sfo", "wolfd", "5", ["update.run"], "installing"),
    ];
    assert.deepEqual(updateTargets(machines, rows), ["mac"]);
  });
});

describe("update everything label", () => {
  it("says Up to date and is not clickable at zero, and shows the count only above zero", () => {
    assert.deepEqual(updateAllLabel(0), { label: "Up to date", clickable: false });
    assert.deepEqual(updateAllLabel(3), { label: "Update everything (3)", clickable: true });
  });
});

it("does not call a sent update failed while the machine is still waiting for its wolves", () => {
  const sent = { state: "sent" as const, at: Date.now() - 20 * 60_000, claim: 1, oldFailed: [] };
  const rows = [{ machine: "a", name: "workerd", available: "1.1.0", state: "installing" }];
  assert.equal(sentRun({ ...sent, waited: true }, rows), "running");
  assert.equal(sentRun(sent, rows), "failed");
});
