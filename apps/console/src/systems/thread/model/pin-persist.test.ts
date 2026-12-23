import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { applyAgentTaskPin, hideTask, isTaskHidden, lastAgentTaskPin, resetPinPersist, showTask } from "./pin-persist";

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
};

const call = (callId: string, pinned: boolean, objectId = "task") => ({
  role: "assistant",
  parts: [{ type: "tool-pin", state: "output-available", toolCallId: callId, input: { objectId, pinned } }],
});

describe("pin persistence", () => {
  beforeEach(() => {
    store.clear();
    resetPinPersist();
  });

  it("keeps the task hidden for the item it was hidden for, across a reload, and shows it again for another item", () => {
    hideTask("t1", "work-a");
    resetPinPersist();
    assert.equal(isTaskHidden("t1", "work-a"), true);
    assert.equal(isTaskHidden("t1", "work-b"), false);
    showTask("t1");
    assert.equal(isTaskHidden("t1", "work-a"), false);
  });

  it("reads the agent's last successful task pin call from the transcript and ignores other objects", () => {
    const last = lastAgentTaskPin([call("c1", false), call("c2", true, "chk"), call("c3", true), call("c4", false)] as never);
    assert.deepEqual(last, { callId: "c4", pinned: false });
  });

  it("applies an agent task pin call once, so an owner action made after it is not overridden on replay", () => {
    const last = { callId: "c1", pinned: false };
    applyAgentTaskPin("t1", "work-a", last);
    assert.equal(isTaskHidden("t1", "work-a"), true);
    showTask("t1");
    applyAgentTaskPin("t1", "work-a", last);
    assert.equal(isTaskHidden("t1", "work-a"), false);
  });
});
