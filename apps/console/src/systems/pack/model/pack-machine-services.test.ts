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
      updates: [
        { name: "console", current: "0.1.22", available: "0.1.23", state: "idle" },
        { name: "workerd", current: "0.1.9", available: null, state: "idle" },
      ],
    });
    const c = rows.find((r) => r.label === "console")!;
    assert.deepEqual([c.version, c.next, c.component], ["0.1.22", "0.1.23", "console"]);
    assert.equal(rows.find((r) => r.label === "workerd")!.version, "0.1.9");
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
});
