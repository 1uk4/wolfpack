/** Seam: src/shared/chat-bar/queued-demo (queuedDemoRows): the dev-only sample rows stay off unless asked for. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { queuedDemoRows, dismissQueuedDemo } = await import("./queued-demo.ts");
const { localBlob } = await import("../../systems/thread/model/attachments.ts");
const mem = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => mem.get(k) ?? null } });
afterEach(() => mem.clear());

describe("queuedDemoRows", () => {
  // First on purpose: later tests turn the demo on, which seeds the blobs for the rest of the file.
  it("takes no local blob slots at import or with the demo off, and seeds the sample images once when asked for", () => {
    assert.equal(localBlob("demo-img-1"), undefined);
    queuedDemoRows();
    assert.equal(localBlob("demo-img-1"), undefined);
    mem.set("wolfpack.dev.queuedDemo", "7");
    queuedDemoRows();
    assert.equal(localBlob("demo-img-1")?.type, "image/svg+xml");
  });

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

  it("hand-off samples come first, are separate from the message count (demo-1 was dismissed by the test above), and a dismissed one stays gone", () => {
    mem.set("wolfpack.dev.handoffDemo", "2");
    mem.set("wolfpack.dev.queuedDemo", "2");
    assert.deepEqual(
      queuedDemoRows().map((r) => [r.id, r.kind]),
      [
        ["demo-handoff-1", "handoff"],
        ["demo-handoff-2", "handoff"],
        ["demo-2", "answers"],
      ],
    );
    dismissQueuedDemo("demo-handoff-1");
    assert.deepEqual(
      queuedDemoRows().map((r) => r.id),
      ["demo-handoff-2", "demo-2"],
    );
  });
});
