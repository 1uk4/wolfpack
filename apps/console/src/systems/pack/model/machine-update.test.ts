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
    assert.equal(rollbackLabel({ commands: cmds, previous: "0.2.9" }, { kind: "waiting", head: [], wolves: [], notes: [] }), null);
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
  const now = new Date(2027, 0, 1, 14, 0).getTime();
  const iso = (d: number, h: number, m: number) => new Date(2027, 0, d, h, m).toISOString();
  const waiting = st({ state: "installing", phase: "waiting-idle", pendingIdle: true });
  const lines = (over: Partial<UpdateState>, busyWolves = 0) => {
    const a = updateArea({ ...base, busyWolves, now, state: { ...waiting, ...over } });
    return a.kind === "waiting" ? [...a.head, ...a.wolves, ...a.notes] : a.kind;
  };
  const start = "The update then starts by itself.";
  const force = "Restart now interrupts whatever is still running.";
  const one = "A wolf is finishing what it is doing:";
  const many = "The wolves are finishing what they are doing:";

  for (const [name, item, line] of [
    ["a command", { kind: "command", what: "bash", title: "Fix the build" }, "wolfa: finishing a command in “Fix the build”"],
    ["a reply", { kind: "model" }, "wolfa: finishing a reply"],
    ["a file edit", { kind: "tool", what: "edit" }, "wolfa: finishing a file edit"],
    ["a tool without a plain word", { kind: "tool", what: "show_view" }, "wolfa: finishing a step"],
    ["a loop run", { kind: "loop", title: "Inbox triage" }, "wolfa: finishing a run of the loop “Inbox triage”"],
    ["a sub-agent's work", { kind: "command", what: "bash", subagent: true }, "wolfa: a sub-agent is finishing a command"],
  ] as const) {
    it(`says what a wolf is finishing: ${name}`, () => {
      assert.deepEqual(lines({ waitingOn: [{ wolf: "wolfa", ...item }], waitingUntil: iso(1, 14, 30) }), [
        one,
        line,
        `${start} Anything still running at 14:30 is interrupted.`,
        force,
      ]);
    });
  }
  it("gives each wolf one line and counts the rest", () => {
    const waitingOn = [
      { wolf: "wolfa", kind: "command" as const },
      { wolf: "wolfb", kind: "model" as const },
      { wolf: "wolfa", kind: "model" as const, subagent: true },
    ];
    assert.deepEqual(lines({ waitingOn, waitingMore: 2 }), [
      many,
      "wolfa: finishing a command; a sub-agent is finishing a reply",
      "wolfb: finishing a reply",
      "and 2 more things not listed",
      start,
      force,
    ]);
  });
  it("does not claim one wolf or several when more is waited for than is listed", () => {
    assert.deepEqual(lines({ waitingOn: [{ wolf: "wolfa", kind: "model" }], waitingMore: 1 }), [
      "Still being finished:",
      "wolfa: finishing a reply",
      "and 1 more thing not listed",
      start,
      force,
    ]);
  });
  it("names the day when the limit is past midnight", () => {
    const text = lines({ waitingOn: [{ wolf: "wolfa" }], waitingUntil: iso(2, 0, 10) });
    assert.equal(text[2], `${start} Anything still running at 00:10 tomorrow is interrupted.`);
  });
  it("reads an older machine's report as before and promises no interrupt", () => {
    const waitingOn = [{ wolf: "wolfa", what: "build-check", subagent: true }, { wolf: "wolfb" }];
    assert.deepEqual(lines({ waitingOn }), [many, "wolfa: build-check (sub-agent)", "wolfb", start, force]);
    assert.deepEqual(lines({}, 2), ["Waiting for 2 wolves to go idle.", start, force]);
    assert.deepEqual(lines({}), ["Waiting for wolves to go idle.", start, force]);
  });

  it("says a plain word for a tool name an older hub passes on without its kind", () => {
    assert.equal(lines({ waitingOn: [{ wolf: "wolfa", what: "bash" }] })[1], "wolfa: finishing a command");
  });

  const blocked = (over: Partial<UpdateState>) => updateArea({ ...base, now, state: st({ state: "available", blocked: "stays", ...over }) });
  it("shows a blocked update as still available, with why, not as waiting", () => {
    const state = { waitingOn: [{ wolf: "wolfa", what: "build-check" }] };
    assert.deepEqual(blocked(state), {
      kind: "blocked",
      retries: false,
      head: ["The update is still available. It was not installed because the wolves stayed busy.", "Still busy:"],
      wolves: ["wolfa: build-check"],
      notes: ["Press Update when it finishes.", force],
    });
    assert.equal(updateArea({ ...base, pending: true, state: st({ state: "available", blocked: "stays", ...state }) }).kind, "progress");
  });
  it("gives no reason for a blocked update that the report does not support", () => {
    assert.deepEqual(blocked({ blocked: "retries" }), {
      kind: "blocked",
      retries: true,
      head: ["The update is still available. It was not installed."],
      wolves: [],
      notes: ["It retries by itself within 30 minutes.", force],
    });
    const drains = blocked({ waitingOn: [{ wolf: "wolfa", kind: "command" }] });
    assert.equal(drains.kind === "blocked" && drains.head[0], "The update is still available. It was not installed because the wolves stayed busy.");
  });
});
