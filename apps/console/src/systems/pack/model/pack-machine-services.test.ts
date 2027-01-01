import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { serviceRows } from "./machine-services.ts";

const base = { online: true, isHub: false, workerd: null, bg: null, hub: null, wolves: [], updates: [] };

describe("machine service rows", () => {
  it("lists workerd and one wolfd row per wolf, with the hub first on the hub machine", () => {
    const rows = serviceRows({
      ...base,
      isHub: true,
      hub: { status: "ok", version: "0.1.24" },
      workerd: "0.1.10",
      bg: "ok",
      wolves: [
        { name: "ada", state: "online" },
        { name: "juno", state: "offline" },
      ],
    });
    assert.deepEqual(
      rows.map((r) => r.label),
      ["hub", "workerd", "wolfd", "wolfd"],
    );
    assert.deepEqual(
      rows.filter((r) => r.wolf).map((r) => [r.wolf, r.tone]),
      [
        ["ada", "ok"],
        ["juno", "bad"],
      ],
    );
  });
  it("shows an unknown version as null with a grey dot, never a made-up number", () => {
    const rows = serviceRows({ ...base, wolves: [{ name: "ada", state: "online" }] });
    assert.equal(
      rows.find((r) => r.label === "console"),
      undefined,
    );
    assert.deepEqual(
      rows.filter((r) => r.label === "wolfd").map((r) => [r.version, r.tone]),
      [[null, "ok"]],
    );
    assert.equal(rows.find((r) => r.label === "workerd")!.version, null);
  });
  it("takes versions and the pending update from the hub's update rows", () => {
    const rows = serviceRows({
      ...base,
      versions: { console: "0.1.22" },
      updates: [
        { name: "console", current: "0.1.22", available: "0.1.23", state: "idle" },
        { name: "workerd", current: "0.1.9", available: null, state: "idle" },
      ],
    });
    const c = rows.find((r) => r.label === "console")!;
    assert.deepEqual([c.version, c.next, c.component], ["0.1.22", "0.1.23", null]);
    assert.equal(rows.find((r) => r.label === "workerd")!.version, "0.1.9");
  });
  it("drops the hub's bundled rows on a worker machine, and a console the machine does not run", () => {
    const updates = ["cli", "hubd", "console", "workerd"].map((name) => ({ name, current: "0.1.9", available: null, state: null }));
    const labels = (over: object) => serviceRows({ ...base, updates, ...over }).map((r) => r.label);
    assert.deepEqual(labels({}), ["workerd"]);
    assert.deepEqual(labels({ versions: { console: "0.1.9" } }), ["workerd", "console"]);
    assert.deepEqual(labels({ isHub: true }), ["hub", "workerd", "console", "cli"]);
  });
  it("reads wolfd, console and workerd versions from the machine's presence report and explains each dot", () => {
    const rows = serviceRows({
      ...base,
      bg: "degraded",
      versions: { workerd: "0.1.10", console: "0.1.22", "wolfd/ada": "0.1.19" },
      wolves: [{ name: "ada", state: "online" }],
    });
    assert.deepEqual(
      rows.map((r) => [r.label, r.version]),
      [
        ["workerd", "0.1.10"],
        ["wolfd", "0.1.19"],
        ["console", "0.1.22"],
      ],
    );
    assert.deepEqual(
      rows.map((r) => r.why),
      ["Degraded or updating", "Running", "Running"],
    );
  });
  it("explains an amber workerd dot with the reason the pack health gives", () => {
    const rows = serviceRows({ ...base, bg: "degraded", bgReason: "slow" });
    assert.equal(rows.find((r) => r.label === "workerd")!.why, "Slow: its reports are late");
  });
  it("shows each component once: wolfd/<wolf> feeds that wolf's row and a hub machine's hubd update does not add a second row", () => {
    const rows = serviceRows({
      ...base,
      isHub: true,
      hub: { status: "ok", version: "0.2.0" },
      wolves: [{ name: "alpha", state: "online" }],
      updates: [
        { name: "hubd", current: "0.2.0", available: null, state: null },
        { name: "wolfd/alpha", current: "0.2.0-main.4", available: "0.2.0-main.7", state: null },
      ],
    });
    assert.deepEqual(
      rows.map((r) => r.key),
      ["hub", "workerd", "wolf-alpha"],
    );
    const w = rows.find((r) => r.wolf === "alpha")!;
    assert.deepEqual([w.version, w.next, w.component], ["0.2.0-main.4", "0.2.0-main.7", null]);
  });
  it("gives wolfd, cli and a machine's own hubd/console rows a version and behind state but no Update button", () => {
    const rows = serviceRows({
      ...base,
      isHub: true,
      hub: { status: "ok", version: "0.2.0" },
      wolves: [{ name: "alpha", state: "online" }],
      updates: [
        { name: "hubd", machine: "server-1", current: "0.2.0", available: "0.2.1", state: null },
        { name: "workerd", machine: "server-1", current: "0.1.0", available: "0.1.1", state: null },
        { name: "console", machine: "server-1", current: "0.2.0", available: "0.2.1", state: null },
        { name: "cli", machine: "server-1", current: "0.1.0", available: "0.1.1", state: null },
      ],
    });
    assert.deepEqual(
      rows.map((r) => [r.label, r.next, r.component]),
      [
        ["hub", "0.2.1", null],
        ["workerd", "0.1.1", "workerd"],
        ["wolfd", null, null],
        ["console", "0.2.1", null],
        ["cli", "0.1.1", null],
      ],
    );
  });
  it("prefers the hub's own hubd row over the machine's hubd component on a hub machine, showing one hub row", () => {
    const rows = serviceRows({
      ...base,
      isHub: true,
      hub: { status: "ok", version: "0.2.0" },
      updates: [
        { name: "hubd", machine: "server-1", current: "0.1.9", available: null, state: null },
        { name: "hubd", machine: null, current: "0.2.0", available: "0.2.1", state: null },
      ],
    });
    const hubs = rows.filter((r) => r.key === "hub" || r.label === "hubd");
    assert.equal(hubs.length, 1);
    assert.deepEqual([hubs[0]!.version, hubs[0]!.component], ["0.2.0", "hubd"]);
  });
  it("renders an orphan wolfd/<wolf> row as its own row and gives the second wolf its own version", () => {
    const rows = serviceRows({
      ...base,
      wolves: [
        { name: "ada", state: "online" },
        { name: "juno", state: "online" },
      ],
      updates: [
        { name: "wolfd/ada", current: "1.0.0", available: "1.1.0", state: null },
        { name: "wolfd/juno", current: "1.0.5", available: "1.1.0", state: null },
        { name: "wolfd/ghost", current: "0.9.0", available: null, state: null },
      ],
    });
    assert.deepEqual(
      rows.filter((r) => r.wolf).map((r) => [r.wolf, r.version, r.next, r.component]),
      [
        ["ada", "1.0.0", "1.1.0", null],
        ["juno", "1.0.5", "1.1.0", null],
      ],
    );
    const ghost = rows.find((r) => r.label === "wolfd/ghost")!;
    assert.deepEqual([ghost.version, ghost.component], ["0.9.0", null]);
  });
});
