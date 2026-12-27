/** The Work service's reads of the approval requests. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mutations, queries } from "./service.ts";

describe("work service approval requests", () => {
  it("asks for message requests, in the list and when checking whether a conflicting one is settled", async () => {
    const asked: unknown[] = [];
    const api = {
      work: {
        listRequests: async (a: unknown) => {
          asked.push(a);
          return { requests: [{ id: "r1", status: "pending" }] };
        },
        approveRequest: async () => {
          throw Object.assign(new Error("changed"), { code: "conflict" });
        },
      },
    };
    await (queries.requests(api as never).queryFn as (c: object) => Promise<unknown>)({});
    await assert.rejects(async () => mutations.decide(api as never).mutationFn({ rid: "r1", decision: "approve" }), /changed/);
    assert.deepEqual(asked, [{ query: { include: "message" } }, { query: { include: "message" } }]);
  });
});
