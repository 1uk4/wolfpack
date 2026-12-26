import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { wolfMutations } from "./service.ts";

describe("saving wolf settings", () => {
  it("sends the view's etag as If-Match with the dotted-key edit", async () => {
    const seen: unknown[] = [];
    const api = {
      wolves: {
        updateSettings: async (...a: unknown[]) => {
          seen.push(a);
          return {};
        },
      },
    };
    await wolfMutations.putWolfSettings(api as never).mutationFn({ name: "ada", etag: "e1", set: { "models.main.model": "m-1" } } as never);
    assert.deepEqual(seen, [[{ path: { name: "ada" }, body: { set: { "models.main.model": "m-1" } } }, { ifMatch: "e1" }]]);
  });
});
