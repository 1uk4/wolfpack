/** The needs-you service: what the bell's hooks read and write. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { events, keys, mutations, queries } from "./needs-you-service.ts";

describe("needs-you service", () => {
  it("clearing a loop item posts its work id and rereads the list", async () => {
    const calls: unknown[] = [];
    const api = { work: { clearLoopAttention: async (a: unknown) => (calls.push(a), { cleared: true }) } };
    const m = mutations.clearLoop(api as never);
    await m.mutationFn({ workId: "work-a" });
    assert.deepEqual(calls, [{ path: { id: "work-a" } }]);
    assert.deepEqual(m.invalidate!({ workId: "work-a" }, {}), [keys.list()]);
  });

  it("follows `next` for as many pages as asked, oldest first", async () => {
    const api = {
      needsYou: {
        list: async (a: { query: { cursor?: string } }) =>
          a.query.cursor ? { items: ["b"], next: "p3", counts: {}, stale: [] } : { items: ["a"], next: "p2", counts: {}, stale: [] },
      },
    };
    const got = await (queries.pages(api as never, 2).queryFn as (c: object) => Promise<{ items: unknown; next: unknown }>)({});
    assert.deepEqual([got.items, got.next], [["a", "b"], "p3"]);
  });

  it("asks for the largest page each time, dropping `held`, then tool calls, then messages, as an older hub refuses", async () => {
    const asked: unknown[] = [];
    const list = { items: [], counts: {}, stale: [], next: null };
    const api = {
      needsYou: {
        list: async (a: { query?: unknown }) => {
          asked.push(a.query);
          if (Object.keys(a.query as object).some((k) => k !== "limit")) throw Object.assign(new Error("Unrecognized key"), { code: "invalid_request" });
          return list;
        },
      },
    };
    const q = queries.list(api as never);
    assert.equal(await (q.queryFn as (c: object) => Promise<unknown>)({}), list);
    assert.deepEqual(asked, [
      { limit: 200, include: "tool_call", held: "1" },
      { limit: 200, include: "tool_call" },
      { limit: 200, include: "message" },
      { limit: 200 },
    ]);
  });

  it("passes on any failure other than an older hub's refusal of the parameter", async () => {
    let asked = 0;
    const api = {
      needsYou: {
        list: async () => {
          asked++;
          throw Object.assign(new Error("hub down"), { code: "unavailable" });
        },
      },
    };
    const q = queries.list(api as never);
    await assert.rejects(async () => (q.queryFn as (c: object) => Promise<unknown>)({}), /hub down/);
    assert.equal(asked, 1);
  });

  it("the needs-you topic rereads the list, and the list keeps a device copy for the bell's stored view", () => {
    assert.deepEqual(events.topics["needs-you"]!.keys!({} as never), [keys.list(), ["tool-ask"]]);
    assert.equal(queries.list({} as never).meta?.persist, true);
  });
});
