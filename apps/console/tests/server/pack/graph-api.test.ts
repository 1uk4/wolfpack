import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPackGraphApi } from "../../../src/server/pack/graph-api.ts";

const hubGraph = { v: 1, pack: "demo", at: 1, nodes: [{ id: "wolf:alpha", kind: "wolf", label: "alpha" }], edges: [] };
const req = (auth = true) => new Request("http://x/api/graph/pack", { headers: auth ? { authorization: "Bearer tok" } : {} });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

describe("GET /api/graph/pack", () => {
	it("returns the hub graph plus a thr: node and runs edge for each live thread", async () => {
		const api = createPackGraphApi({
			env: { WOLFPACK_HUB_URL: "http://hub" },
			fetch: (async (u: string) => (String(u).endsWith("/v1/graph") ? json(hubGraph) : json({ wolves: [{ name: "alpha", threads: [{ id: "t1", title: "Fix it" }] }, { name: "ghost", threads: [{ id: "t9" }] }] }))) as typeof fetch,
		});
		const body = await (await api.get(req())).json();
		assert.deepEqual(body.nodes.map((n: { id: string }) => n.id), ["thr:t1", "wolf:alpha"]);
		assert.deepEqual(body.edges, [{ from: "wolf:alpha", to: "thr:t1", kind: "runs" }]);
	});

	it("still answers the hub graph when presence fails, and 401s without a bearer", async () => {
		const api = createPackGraphApi({ env: { WOLFPACK_HUB_URL: "http://hub" }, fetch: (async (u: string) => (String(u).endsWith("/v1/graph") ? json(hubGraph) : json({}, 500))) as typeof fetch });
		assert.equal((await (await api.get(req())).json()).nodes.length, 1);
		assert.equal((await api.get(req(false))).status, 401);
	});
});
