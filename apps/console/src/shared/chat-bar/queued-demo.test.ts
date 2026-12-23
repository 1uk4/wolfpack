/** Seam: src/shared/chat-bar/queued-demo (queuedDemoRows): the dev-only sample rows stay off unless asked for. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { queuedDemoRows, dismissQueuedDemo } = await import("./queued-demo.ts");
const mem = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => mem.get(k) ?? null } });
afterEach(() => mem.clear());

describe("queuedDemoRows", () => {
  it("is empty when unset or out of range, and gives N sample rows when set", () => {
    assert.deepEqual(queuedDemoRows(), []);
    mem.set("wolfpack.dev.queuedDemo", "9");
    assert.deepEqual(queuedDemoRows(), []);
    mem.set("wolfpack.dev.queuedDemo", "2");
    assert.deepEqual(
      queuedDemoRows().map((r) => r.text),
      ["Also check whether orion finished the nightly sweep", "Questionnaire answers"],
    );
  });

  it("dismissing a demo message row removes only it; message rows are removable, answers rows are not", () => {
    mem.set("wolfpack.dev.queuedDemo", "3");
    assert.deepEqual(
      queuedDemoRows().map((r) => [r.id, r.removable === true]),
      [
        ["demo-1", true],
        ["demo-2", false],
        ["demo-3", true],
      ],
    );
    dismissQueuedDemo("demo-1");
    assert.deepEqual(
      queuedDemoRows().map((r) => r.id),
      ["demo-2", "demo-3"],
    );
  });
});
