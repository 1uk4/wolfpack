// The needs-you bell's pure rules (F17-5): the badge text, where an item links when systems are off, and which items raise an OS notification.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { badgeText, itemHref, notifyFresh } from "./needs-you-model.ts";
import { workLinks } from "../../systems/work/links.ts";

const card = (wolf: string, threadId: string, callId: string, extra: Record<string, unknown> = {}) => ({
  key: `card:${wolf}:${threadId}:${callId}`,
  kind: "card" as const,
  raisedAt: "2026-12-01T10:00:00Z",
  headline: "Q",
  wolf,
  threadId,
  callId,
  ...extra,
});
const approval = {
  key: "approval:r1",
  kind: "approval" as const,
  raisedAt: "2026-12-01T10:00:00Z",
  headline: "graduate approval: work-wolfpack-AAA",
  requestId: "r1",
  workId: "work-wolfpack-AAA",
};
const threadSystem = { id: "thread", required: true, links: { item: (id: string) => `#/threads?id=${id}` } };
const workSystem = { id: "work", required: false, links: workLinks };

describe("badgeText", () => {
  it("is empty at 0, the number up to 9 and 9+ above", () => {
    assert.deepEqual([0, 1, 9, 10, 250].map(badgeText), ["", "1", "9", "9+", "9+"]);
  });
});

describe("itemHref", () => {
  it("links a card to its host thread (the parent for a sub-agent's card) and an approval to the Needs you page", () => {
    const systems = [threadSystem, workSystem] as never;
    assert.equal(itemHref(card("luna", "sub", "c1", { hostThreadId: "home" }), systems, []), "#/threads?id=home");
    assert.equal(itemHref(card("luna", "t1", "c1"), systems, []), "#/threads?id=t1");
    assert.equal(itemHref(approval, systems, []), "#/needs-you");
  });

  it("still works with Work hidden and Threads missing: the page for an approval, the plain thread address for a card", () => {
    assert.equal(itemHref(approval, [threadSystem, workSystem] as never, ["work"]), "#/needs-you");
    assert.equal(itemHref(approval, [] as never, []), "#/needs-you");
    assert.equal(itemHref(card("luna", "t 1", "c1"), [] as never, []), "#/threads?id=t%201");
  });
});

describe("notifyFresh", () => {
  it("raises nothing on the first snapshot but remembers what it saw", () => {
    const r = notifyFresh(null, { items: [card("luna", "t1", "c1")], stale: [] });
    assert.deepEqual(r.fresh, []);
    assert.deepEqual([...r.seen], ["card:luna:t1:c1"]);
  });

  it("raises each new item once, approvals too, and keeps the keys of a wolf that did not answer", () => {
    const first = notifyFresh(new Set(["card:luna:t1:c1", "card:rex:t9:c9"]), {
      items: [card("luna", "t1", "c1"), card("luna", "t2", "c2"), approval],
      stale: ["rex"],
    });
    assert.deepEqual(
      first.fresh.map((i) => i.key),
      ["card:luna:t2:c2", "approval:r1"],
    );
    assert.deepEqual([...first.seen].sort(), ["approval:r1", "card:luna:t1:c1", "card:luna:t2:c2", "card:rex:t9:c9"]);
    const again = notifyFresh(first.seen, { items: [card("luna", "t1", "c1"), card("luna", "t2", "c2"), approval], stale: ["rex"] });
    assert.deepEqual(again.fresh, []);
  });

  it("is silent about the cards in the first good answer of a wolf that did not answer the first snapshot, and only then", () => {
    const first = notifyFresh(null, { items: [], stale: ["rex"] });
    const still = notifyFresh(first.seen, { items: [], stale: ["rex"] });
    const back = notifyFresh(still.seen, { items: [card("rex", "t9", "c9")], stale: [] });
    assert.deepEqual(back.fresh, []);
    const next = notifyFresh(back.seen, { items: [card("rex", "t9", "c9"), card("rex", "t8", "c8")], stale: [] });
    assert.deepEqual(
      next.fresh.map((i) => i.key),
      ["card:rex:t8:c8"],
    );
  });

  it("forgets a key that left the list, so a card raised again is announced again", () => {
    const gone = notifyFresh(new Set(["card:luna:t1:c1"]), { items: [], stale: [] });
    assert.deepEqual([...gone.seen], []);
    assert.equal(notifyFresh(gone.seen, { items: [card("luna", "t1", "c1")], stale: [] }).fresh.length, 1);
  });

  it("raises conflicts and loops, and a loop again only when a later run replaces it", () => {
    const at = "2026-12-01T10:00:00Z";
    const conflict = { key: "conflict:x", kind: "conflict" as const, raisedAt: at, headline: "Conflict: a" };
    const loop = { key: "loop:work-wolfpack-AAA", kind: "loop" as const, raisedAt: at, headline: "a: b" };
    const first = notifyFresh(new Set(), { items: [conflict, loop], stale: [] });
    assert.deepEqual(first.fresh, [conflict, loop]);
    const later = { ...loop, raisedAt: "2026-12-01T12:00:00Z" };
    const again = notifyFresh(first.seen, { items: [{ ...conflict, raisedAt: later.raisedAt }, later], stale: [] });
    assert.deepEqual(again.fresh, [later]);
  });

  it("leaves a tool request's card to its approval, and stays quiet when a seen card gets a held answer", () => {
    const toolAsk = card("luna", "t1", "c1", { card: { tool: "ask", fields: [], meta: { row: "tool-ask" } } });
    assert.deepEqual(notifyFresh(new Set(), { items: [toolAsk], stale: [] }).fresh, []);
    const seen = new Set(["card:luna:t2:c2"]);
    assert.deepEqual(notifyFresh(seen, { items: [card("luna", "t2", "c2", { heldAnswer: { q: { value: "x" } } })], stale: [] }).fresh, []);
  });
});
