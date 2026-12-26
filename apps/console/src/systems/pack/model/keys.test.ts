import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { keyMachineOf } from "./keys";

const machine = { id: "box-a", link: "online", roles: [] };
const presence = (keys?: { slot: string; present: boolean; source?: "pack" | "env" }[]) => ({
  machines: [{ id: "box-a", machine: "box-a", entries: [{ kind: "workerd", id: "w", ...(keys ? { keys } : {}) }] }],
  hub: { machine: "other", entry: {} },
});
const answer = { machineKey: { publicKey: "pk", fingerprint: "fp", changed: false } };

describe("keyMachineOf slots", () => {
  it("takes slots and sources from the workerd presence entry", () => {
    const m = keyMachineOf(
      machine,
      answer,
      presence([
        { slot: "anthropic", present: true, source: "env" },
        { slot: "deepgram", present: true, source: "pack" },
      ]),
    );
    assert.deepEqual(m.slots, [
      { slot: "anthropic", present: true, source: "env" },
      { slot: "deepgram", present: true, source: "pack" },
    ]);
    assert.equal(m.canSetKeys, true);
    assert.equal(m.pubkey, "pk");
  });
  it("has no slots without presence keys", () => {
    assert.deepEqual(keyMachineOf(machine, answer, presence()).slots, []);
    assert.deepEqual(keyMachineOf(machine, answer, null).slots, []);
  });
});
