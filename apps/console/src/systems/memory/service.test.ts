/** Seam: memory service queries: the tree reads memory.tree for a wolf; with a work id it reads that node's observations (limit passed); keys differ per wolf and node. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const memory = await import("./service.ts");

type Call = { op: string; arg: unknown };
function fakeApi(calls: Call[]) {
  return {
    memory: {
      tree: async (arg: unknown) => {
        calls.push({ op: "tree", arg });
        return { nodes: [] };
      },
      nodeObservations: async (arg: unknown) => {
        calls.push({ op: "nodeObservations", arg });
        return { pending: [] };
      },
    },
  } as never;
}
const ctx = { signal: new AbortController().signal };

describe("memory tree service", () => {
  it("reads the whole tree for a wolf when no work id is given", async () => {
    const calls: Call[] = [];
    const def = memory.queries.tree(fakeApi(calls), "alpha");
    await def.queryFn(ctx);
    assert.deepEqual(calls, [{ op: "tree", arg: { path: { name: "alpha" } } }]);
  });

  it("reads one node's observations, with the limit, when a work id is given", async () => {
    const calls: Call[] = [];
    const def = memory.queries.tree(fakeApi(calls), "alpha", "w1");
    await def.queryFn(ctx);
    assert.deepEqual(calls, [{ op: "nodeObservations", arg: { path: { name: "alpha", workId: "w1" }, query: { limit: 100 } } }]);
  });

  it("keys the tree and each node apart per wolf", () => {
    assert.deepEqual(memory.keys.tree("alpha"), ["memory", "tree", "alpha"]);
    assert.deepEqual(memory.keys.node("alpha", "w1"), ["memory", "tree", "alpha", "w1"]);
    assert.notDeepEqual(memory.keys.tree("alpha"), memory.keys.tree("wolf2"));
  });
});
