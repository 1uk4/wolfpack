/** Seam: systems/thread/model/ledger: the "who → whom" label and who sent each user message of a child thread. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { ledgerSender, userMessageSenders, messageSenders } = await import("./ledger.ts");

const e = (id: number, from: string, to: string, text: string) => ({ id, at: "2026-12-03T10:00:00.000Z", from, to, kind: "steer", text }) as never;

describe("ledger sender label", () => {
  it("words each party the owner's way: you for the owner", () => {
    assert.equal(ledgerSender({ from: "parent", to: "child" }), "parent → child");
    assert.equal(ledgerSender({ from: "owner", to: "child" }), "you → child");
    assert.equal(ledgerSender({ from: "child", to: "parent" }), "child → parent");
    assert.equal(ledgerSender({ from: "system", to: "parent" }), "system → parent");
  });
});

describe("who sent each user message", () => {
  it("matches each message to the first unused hand-off with the same text, in id order", () => {
    const entries = [e(2, "owner", "child", "stop early"), e(1, "parent", "child", "brief"), e(3, "child", "parent", "done")];
    assert.deepEqual(userMessageSenders(["brief", "stop early"], entries), ["parent", "owner"]);
  });

  it("uses each hand-off once and defaults an unmatched message to the parent", () => {
    const entries = [e(1, "owner", "child", "again")];
    assert.deepEqual(userMessageSenders(["again", "again", "rewritten brief"], entries), ["owner", "parent", "parent"]);
    assert.deepEqual(userMessageSenders(["x"], null), ["parent"]);
  });

  it("matches across differing whitespace, so an owner message keeps its sender", () => {
    assert.deepEqual(userMessageSenders(["stop   early\nplease"], [e(1, "owner", "child", "stop early please")]), ["owner"]);
  });

  it("labels an unknown party by its own name instead of failing", () => {
    assert.equal(ledgerSender({ from: "operator", to: "child" } as never), "operator → child");
  });
});

describe("sender of each transcript message", () => {
  it("keys user messages by id to their sender and leaves assistant messages out", () => {
    const msgs = [
      { id: "m1", role: "user", parts: [{ type: "text", text: "brief" }] },
      { id: "m2", role: "assistant", parts: [{ type: "text", text: "ok" }] },
      { id: "m3", role: "user", parts: [{ type: "text", text: "a" }, { type: "text", text: "b" }, { type: "tool" }] },
    ] as never[];
    const entries = [e(1, "parent", "child", "brief"), e(2, "owner", "child", "a\nb")];
    assert.deepEqual(
      [...messageSenders(msgs, entries)],
      [
        ["m1", "parent"],
        ["m3", "owner"],
      ],
    );
  });
});
