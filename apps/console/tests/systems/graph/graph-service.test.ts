/** The graph service: what one read of the map is, and which event reads it again. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { events, keys, queries } from "../../../src/systems/graph/service.ts";

const kb = { nodes: [{ id: "dom:a", kind: "domain", label: "a", depth: 0 }], edges: [], layers: { archivedWork: false, denTopics: false }, domain: null, domains: [], generated: "2026-01-01T00:00:00Z" };
const read = (api: unknown) => (queries.map(api as never).queryFn as (c: unknown) => Promise<{ wolves: unknown[] }>)({ signal: new AbortController().signal });

describe("graph service", () => {
	it("a failed pack read leaves the map without wolves instead of failing it, and a failed KB read fails it", async () => {
		const out = await read({ kb: { graph: async () => kb }, graph: { get: async () => { throw new Error("pack down"); } } });
		assert.deepEqual(out.wolves, []);
		await assert.rejects(read({ kb: { graph: async () => { throw new Error("kb down"); } }, graph: { get: async () => null } }), /kb down/);
	});

	it("graph.changed reads the map again, and nothing is kept on the device", () => {
		assert.deepEqual(events.topics["graph.changed"]!.keys!({} as never), [keys.map()]);
		assert.equal(queries.map({} as never).meta, undefined);
	});
});
