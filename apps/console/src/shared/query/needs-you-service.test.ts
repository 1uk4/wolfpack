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

  it("an approve sends no body, a reject sends the trimmed reason (or none), and either rereads the list", async () => {
    const calls: unknown[] = [];
    const api = {
      work: {
        approveRequest: async (a: unknown) => {
          calls.push(["approve", a]);
          return {};
        },
        rejectRequest: async (a: unknown) => {
          calls.push(["reject", a]);
          return {};
        },
      },
    };
    const m = mutations.decide(api as never);
    await m.mutationFn({ rid: "r1", decision: "approve" });
    await m.mutationFn({ rid: "r2", decision: "reject", reason: "  too big " });
    await m.mutationFn({ rid: "r3", decision: "reject", reason: "   " });
    assert.deepEqual(calls, [
      ["approve", { path: { rid: "r1" } }],
      ["reject", { path: { rid: "r2" }, body: { reason: "too big" } }],
      ["reject", { path: { rid: "r3" }, body: {} }],
    ]);
    assert.deepEqual(m.invalidate!({ rid: "r1", decision: "approve" }, {}), [keys.list()]);
  });

  it("asks for the largest page each time: tool calls, then messages only, then neither, as an older hub refuses", async () => {
    const asked: unknown[] = [];
    const list = { items: [], counts: {}, stale: [], next: null };
    const api = {
      needsYou: {
        list: async (a: { query?: unknown }) => {
          asked.push(a.query);
          if ((a.query as { include?: string }).include) throw Object.assign(new Error("Unrecognized key"), { code: "invalid_request" });
          return list;
        },
      },
    };
    const q = queries.list(api as never);
    assert.equal(await (q.queryFn as (c: object) => Promise<unknown>)({}), list);
    assert.deepEqual(asked, [{ limit: 200, include: "tool_call" }, { limit: 200, include: "message" }, { limit: 200 }]);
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
