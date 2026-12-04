/** Seam: memory service queries: the tree reads memory.tree for a wolf; with a work id it reads that node's observations (limit passed); keys differ per wolf and node. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const memory = await import("../../../src/systems/memory/service.ts");

type Call = { op: string; arg: unknown };
function fakeApi(calls: Call[]) {
	return {
		memory: {
			tree: async (arg: unknown) => { calls.push({ op: "tree", arg }); return { nodes: [] }; },
			nodeObservations: async (arg: unknown) => { calls.push({ op: "nodeObservations", arg }); return { pending: [] }; },
		},
	} as never;
}
const ctx = { signal: new AbortController().signal };

describe("memory tree service", () => {
	it("reads the whole tree for a wolf when no work id is given", async () => {
		const calls: Call[] = [];
		const def = memory.queries.tree(fakeApi(calls), "hal");
		await def.queryFn(ctx);
		assert.deepEqual(calls, [{ op: "tree", arg: { path: { name: "hal" } } }]);
	});

	it("reads one node's observations, with the limit, when a work id is given", async () => {
		const calls: Call[] = [];
		const def = memory.queries.tree(fakeApi(calls), "hal", "w1");
		await def.queryFn(ctx);
		assert.deepEqual(calls, [{ op: "nodeObservations", arg: { path: { name: "hal", workId: "w1" }, query: { limit: 100 } } }]);
	});

	it("keys the tree and each node apart per wolf", () => {
		assert.deepEqual(memory.keys.tree("hal"), ["memory", "tree", "hal"]);
		assert.deepEqual(memory.keys.node("hal", "w1"), ["memory", "tree", "hal", "w1"]);
		assert.notDeepEqual(memory.keys.tree("hal"), memory.keys.tree("jack"));
	});
});
