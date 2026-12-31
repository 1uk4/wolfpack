import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { UpdateState } from "@wolfpack/client/runtime";
import { hubHostId, isDowngradeSwitch, rollbackLabel, updateArea, updateArrivalMachine, type MachineUpdateInput } from "./machine-update.ts";

const st = (o: Partial<UpdateState>): UpdateState => ({
  target: "pack",
  host: "server-1",
  state: "idle",
  current: "0.2.1",
  latest: null,
  progress: null,
  lastCheck: null,
  channel: "stable",
  auto: "off",
  ...o,
});
const base: MachineUpdateInput = { online: true, commands: ["update.run", "update.rollback"], state: undefined, bundle: true, behind: [], busyWolves: 0 };

describe("updateArea", () => {
  it("offers one whole-machine Update with the versions when the bundle is behind", () => {
    assert.deepEqual(
      updateArea({
        ...base,
        behind: [
          { name: "wolfd", current: "0.2.1", available: "0.2.5" },
          { name: "workerd", current: "0.2.1", available: "0.2.5" },
        ],
      }),
      { kind: "available", from: "0.2.1", to: "0.2.5", legacy: false },
    );
  });
  it("shows the waiting-for-idle line with the busy wolf count", () => {
    assert.deepEqual(updateArea({ ...base, busyWolves: 2, state: st({ state: "installing", phase: "waiting-idle", pendingIdle: true }) }), {
      kind: "waiting",
      wolves: 2,
    });
  });
  it("maps updater phases to live labels", () => {
    assert.equal((updateArea({ ...base, state: st({ state: "downloading" }) }) as { phase: string }).phase, "downloading");
    assert.equal((updateArea({ ...base, state: st({ state: "installing", phase: "restarting" }) }) as { phase: string }).phase, "restarting");
    assert.equal((updateArea({ ...base, state: st({ state: "installing", phase: "checking-health" }) }) as { phase: string }).phase, "checking");
    assert.equal((updateArea({ ...base, state: st({ state: "installing" }) }) as { phase: string }).phase, "switching");
    assert.equal((updateArea({ ...base, state: st({ state: "updated" }) }) as { phase: string }).phase, "healthy");
  });
  it("reports a failure with its code, and a rollback as rolled back", () => {
    assert.deepEqual(updateArea({ ...base, state: st({ state: "failed", error: { code: "checksum", message: "Checksum mismatch", retryable: true } }) }), {
      kind: "failed",
      code: "checksum",
      message: "Checksum mismatch",
      rolledBack: false,
      retryable: true,
    });
    const r = updateArea({ ...base, state: st({ state: "failed", error: { code: "unhealthy", message: "the previous one is running", retryable: true } }) });
    assert.equal(r.kind === "failed" && r.rolledBack, true);
  });
  it("says why there is no button on a machine that does not advertise update.run", () => {
    const a = updateArea({ ...base, commands: [], bundle: false, behind: [{ name: "workerd", current: "0.1", available: "0.2" }] });
    assert.equal(a.kind, "unsupported");
  });
  it("an older worker that advertises update.run still gets the one Update (marked legacy) when a row is behind, and Up to date otherwise", () => {
    const old = { ...base, commands: ["update.run"], bundle: false };
    assert.deepEqual(updateArea({ ...old, behind: [{ name: "wolfd", current: "0.2.1-main.4", available: "0.2.1-main.8" }] }), {
      kind: "available",
      from: "0.2.1-main.4",
      to: "0.2.1-main.8",
      legacy: true,
    });
    assert.deepEqual(updateArea(old), { kind: "none" });
  });
  it("an older worker's failed status keeps Retry", () => {
    const a = updateArea({
      ...base,
      commands: ["update.run"],
      bundle: false,
      state: st({ state: "failed", error: { code: "network", message: "no route", retryable: true } }),
    });
    assert.equal(a.kind === "failed" && a.retryable, true);
  });
});

describe("channel switch and arrival", () => {
  it("warns on main to stable only", () => {
    assert.equal(isDowngradeSwitch("main", "stable"), true);
    assert.equal(isDowngradeSwitch("stable", "main"), false);
  });
  it("reads the machine from ?update=<machine> and the old machine:component form", () => {
    assert.equal(updateArrivalMachine("server-1"), "server-1");
    assert.equal(updateArrivalMachine("server-1:workerd,wolfd"), "server-1");
  });
});

describe("rollbackLabel", () => {
  const cmds = ["update.run", "update.rollback"];
  it("names the previous version and hides when there is none or an update is running", () => {
    assert.equal(rollbackLabel({ commands: cmds, previous: "0.2.9" }, { kind: "none" }), "Roll back to v0.2.9");
    assert.equal(rollbackLabel({ commands: cmds, previous: null }, { kind: "none" }), null);
    assert.equal(rollbackLabel({ commands: cmds, previous: "0.2.9" }, { kind: "waiting", wolves: 1 }), null);
  });
});

describe("updateArea edge cases", () => {
  it("rollback-unhealthy is a failure, not a rollback; unhealthy is a rollback", () => {
    const f = (code: string) =>
      updateArea({ ...base, state: st({ state: "failed", error: { code, message: "m", retryable: code !== "rollback-unhealthy" } }) });
    assert.deepEqual(f("rollback-unhealthy"), { kind: "failed", code: "rollback-unhealthy", message: "m", rolledBack: false, retryable: false });
    assert.deepEqual(f("unhealthy"), { kind: "failed", code: "unhealthy", message: "m", rolledBack: true, retryable: true });
    assert.deepEqual(f("downgrade-refused"), { kind: "failed", code: "downgrade-refused", message: "m", rolledBack: false, retryable: true });
  });
  it("an idle state with an error shows the error", () => {
    assert.deepEqual(updateArea({ ...base, state: st({ state: "idle", error: { code: "network", message: "no route", retryable: true } }) }), {
      kind: "failed",
      code: "network",
      message: "no route",
      rolledBack: false,
      retryable: true,
    });
  });
  it("a machine without update.run stays unsupported even with a reported state", () => {
    assert.equal(updateArea({ ...base, commands: [], state: st({ state: "failed" }) }).kind, "unsupported");
  });
  it("a Retry in flight shows progress, not the stale failure", () => {
    assert.deepEqual(updateArea({ ...base, pending: true, state: st({ state: "failed", error: { code: "checksum", message: "x", retryable: true } }) }), {
      kind: "progress",
      label: "Starting the update",
      phase: "switching",
    });
  });
});

describe("hubHostId", () => {
  it("is the first hub-role machine by id, and null when none has the role", () => {
    assert.equal(
      hubHostId([
        { id: "beta", roles: ["hub"] },
        { id: "alpha", roles: ["hub", "worker"] },
        { id: "server-1", roles: ["worker"] },
      ]),
      "alpha",
    );
    assert.equal(hubHostId([{ id: "alpha", roles: ["worker"] }]), null);
  });
});

describe("updateArea waiting for busy wolves", () => {
  const waiting = st({ state: "installing", phase: "waiting-idle", pendingIdle: true });
  it("names what each wolf runs and counts the rest; an older machine names nothing", () => {
    const waitingOn = [{ wolf: "wolfa", what: "build-check", subagent: true }, { wolf: "wolfb" }];
    assert.deepEqual(updateArea({ ...base, state: { ...waiting, waitingOn, waitingMore: 2 } }), {
      kind: "waiting",
      wolves: 0,
      on: ["wolfa: build-check (sub-agent)", "wolfb"],
      more: 2,
    });
    assert.deepEqual(updateArea({ ...base, state: waiting }), { kind: "waiting", wolves: 0 });
  });
  it("shows a blocked update as not started, not as waiting", () => {
    const blocked = st({ state: "available", blocked: "stays", waitingOn: [{ wolf: "wolfa" }] });
    assert.deepEqual(updateArea({ ...base, state: blocked }), { kind: "blocked", retries: false, on: ["wolfa"] });
    assert.equal(updateArea({ ...base, pending: true, state: blocked }).kind, "progress");
  });
});
