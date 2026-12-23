/** The thread's paged-ask service: the card query key, the writes to wolfd's ask session, what each write refreshes, and which events read the card again. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { events, keys, mutations, queries } from "./service.ts";

const calls: unknown[][] = [];
const api = {
  threads: {
    getCard: async (a: unknown) => (calls.push(["getCard", a]), { callId: "c1" }),
    saveCardPage: async (a: unknown) => (calls.push(["saveCardPage", a]), { accepted: true }),
    putCardNote: async (a: unknown) => (calls.push(["putCardNote", a]), { accepted: true }),
    submitCard: async (a: unknown) => (calls.push(["submitCard", a]), {}),
    bindCardText: async (a: unknown) => (calls.push(["bindCardText", a]), { accepted: true }),
  },
};
const sig = { signal: new AbortController().signal };

describe("thread card service", () => {
  it("reads a card under [thread, id, card, cardId] with the thread and call id as path", async () => {
    calls.length = 0;
    const q = queries.card(api as never, "alpha-1", "c1");
    assert.deepEqual(q.queryKey, ["thread", "alpha-1", "card", "c1"]);
    await q.queryFn(sig);
    assert.deepEqual(calls, [["getCard", { path: { id: "alpha-1", callId: "c1" } }]]);
  });

  it("sends each write to its op, and only a submit also refreshes the thread detail", async () => {
    calls.length = 0;
    const card = ["thread", "alpha-1", "card", "c1"];
    const save = mutations.savePage(api as never, "alpha-1", "c1");
    await save.mutationFn({ page: 2, body: { answers: {}, goto: 3 } as never });
    assert.deepEqual(calls[0], ["saveCardPage", { path: { id: "alpha-1", callId: "c1", page: "2" }, body: { answers: {}, goto: 3 } }]);
    assert.deepEqual(save.invalidate!({} as never, {} as never), [card]);

    const note = mutations.note(api as never, "alpha-1", "c1");
    await note.mutationFn({ text: "hi" });
    assert.deepEqual(calls[1], ["putCardNote", { path: { id: "alpha-1", callId: "c1" }, body: { text: "hi" } }]);

    const bind = mutations.bindText(api as never, "alpha-1", "c1");
    await bind.mutationFn({ qid: "q1", body: { text: "x" } as never });
    assert.deepEqual(calls[2], ["bindCardText", { path: { id: "alpha-1", callId: "c1", qid: "q1" }, body: { text: "x" } }]);

    const submit = mutations.submit(api as never, "alpha-1", "c1");
    await submit.mutationFn({ answers: {} } as never);
    assert.deepEqual(calls[3], ["submitCard", { path: { id: "alpha-1", callId: "c1" }, body: { answers: {} } }]);
    assert.deepEqual(submit.invalidate!({} as never, {} as never), [card, keys.detail("alpha-1")]);
    assert.deepEqual(submit.invalidateOnError!({} as never, {} as never), [card]);
  });

  it("card-pending (ids on the card) and card-settled (ids on top) read that one card again; a frame naming no thread reads nothing", () => {
    const keysOf = events.topics["thread.events"]!.keys!;
    assert.deepEqual(keysOf({ type: "card-pending", card: { callId: "c1", threadId: "alpha-1", card: { tool: "ask", fields: [] }, raisedAt: "" } }), [
      ["thread", "alpha-1", "card", "c1"],
    ]);
    assert.deepEqual(keysOf({ type: "card-settled", threadId: "alpha-1", callId: "c1" }), [
      ["thread", "alpha-1", "card", "c1"],
      ["thread", "alpha-1", "git"],
    ]);
    assert.deepEqual(keysOf({ type: "card-pending" }), []);
  });
});
