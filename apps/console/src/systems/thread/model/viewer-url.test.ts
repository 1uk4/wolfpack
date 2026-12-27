/** ?view= mirror (TH-20.12, TH-22.3): the hash carries the top view; a loaded param merges onto the saved stack. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeOnLoad, nextHash } from "./viewer-url.ts";

describe("viewer url", () => {
  it("sets, replaces and removes view in the hash and keeps the path and other params", () => {
    assert.equal(nextHash("#/thread?id=w%2Ft", "kb:a"), "#/thread?id=w%2Ft&view=kb%3Aa");
    assert.equal(nextHash("#/thread?id=w%2Ft&view=kb%3Aa", "work:b"), "#/thread?id=w%2Ft&view=work%3Ab");
    assert.equal(nextHash("#/thread?id=w%2Ft&view=kb%3Aa", null), "#/thread?id=w%2Ft");
    assert.equal(nextHash("#/thread", null), "#/thread");
  });
  it("a parsable view param opens on top of the saved stack without duplicating the saved top; junk merges nothing", () => {
    const saved = { stack: [{ kind: "work", id: "a" }], open: false };
    assert.deepEqual(mergeOnLoad(saved, "kb:b"), {
      stack: [
        { kind: "work", id: "a" },
        { kind: "kb", id: "b" },
      ],
      open: true,
    });
    assert.deepEqual(mergeOnLoad(saved, "work:a"), { stack: [{ kind: "work", id: "a" }], open: true });
    assert.equal(mergeOnLoad(saved, "nonsense"), null);
    assert.equal(mergeOnLoad(saved, null), null);
  });
});
