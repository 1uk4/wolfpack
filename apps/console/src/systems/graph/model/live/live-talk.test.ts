import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { talkToWolf } from "./live-talk.ts";

const threads = {
  ranger: [
    { id: "t1", kind: "home", closed: false },
    { id: "t2", kind: "task", closed: false },
  ],
} as never;

describe("talkToWolf", () => {
  it("attaches the wolf's open home thread when a floating chat exists, else navigates to its page, else does nothing", () => {
    const attached: unknown[] = [];
    assert.equal(
      talkToWolf("ranger", { threads, attach: (r) => attached.push(r), focusComposer: () => {}, navigate: () => assert.fail("no nav") }),
      "composer",
    );
    assert.deepEqual(attached, [{ wolf: "ranger", threadId: "t1" }]);
    const nav: string[] = [];
    assert.equal(talkToWolf("ranger", { threads, focusComposer: () => {}, navigate: (h) => nav.push(h) }), "page");
    assert.equal(nav.length, 1);
    assert.ok(nav[0]!.includes("t1"));
    assert.equal(talkToWolf("alpha", { threads, focusComposer: () => {}, navigate: () => {} }), "none");
  });
});
