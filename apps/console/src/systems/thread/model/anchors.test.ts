/** Seam: src/systems/thread/model/anchors (pure): the anchor of a message, reading it back from a link, and paging earlier until it is found. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { anchorFromRouteHash, messageAnchorId, messageIdFromHash, revealMessage } from "./anchors.ts";

describe("message anchors", () => {
  it("round-trips a message id through the anchor and reads only well-formed ones", () => {
    assert.equal(messageAnchorId("m1"), "message-m1");
    assert.equal(messageIdFromHash("#message-m1"), "m1");
    assert.equal(messageIdFromHash("#message-a-t1-b"), "a-t1-b");
    assert.equal(messageIdFromHash("#message-"), null);
    assert.equal(messageIdFromHash("#other"), null);
    assert.equal(messageIdFromHash("#message-%E0%A4%A"), null); // bad percent-encoding
    assert.equal(messageIdFromHash("#message-a%2Fb"), "a/b");
  });

  it("reads the anchor from the at= query of a thread address, where the hash itself belongs to the router", () => {
    assert.equal(anchorFromRouteHash("#/threads?id=howler%2Ff1&at=message-m7"), "m7");
    assert.equal(anchorFromRouteHash("#/threads?id=howler%2Ff1"), null);
    assert.equal(anchorFromRouteHash("#/threads?at=nope"), null);
    assert.equal(anchorFromRouteHash(""), null);
  });
});

describe("revealMessage", () => {
  /** A thread whose messages come in pages: `pages[i]` is what the i-th loadEarlier adds. */
  function thread(loaded: string[], pages: string[][]) {
    const have = new Set(loaded);
    let next = 0;
    return {
      loads: () => next,
      port: {
        has: (id: string) => have.has(id),
        hasMore: () => next < pages.length,
        loadEarlier: async () => {
          const page = pages[next++] ?? [];
          for (const id of page) have.add(id);
          return page.length;
        },
      },
    };
  }

  it("answers found at once when the message is loaded, without paging", async () => {
    const t = thread(["a"], [["b"]]);
    assert.equal(await revealMessage("a", t.port, 5), "found");
    assert.equal(t.loads(), 0);
  });

  it("pages earlier until the message turns up", async () => {
    const t = thread(["z"], [["y"], ["x"], ["target"], ["w"]]);
    assert.equal(await revealMessage("target", t.port, 10), "found");
    assert.equal(t.loads(), 3);
  });

  it("gives up at the cap, and when there is nothing more to load", async () => {
    const deep = thread(["z"], [["a"], ["b"], ["c"], ["target"]]);
    assert.equal(await revealMessage("target", deep.port, 2), "missing");
    assert.equal(deep.loads(), 2);
    const empty = thread(["z"], [["a"]]);
    assert.equal(await revealMessage("target", empty.port, 10), "missing");
    assert.equal(empty.loads(), 1);
  });
});
