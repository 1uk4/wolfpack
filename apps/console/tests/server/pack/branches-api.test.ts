import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBranchesApi } from "../../../src/server/pack/branches-api.ts";

const tree = { workspace: "acme", home: "main", branches: [] };
const req = (qs: string, auth = true) => new Request(`http://x/api/graph/branches${qs}`, { headers: auth ? { authorization: "Bearer tok" } : {} });
const env = { WOLFPACK_HUB_URL: "http://hub" };

describe("GET /api/graph/branches", () => {
	it("returns each workspace's tree, null for one the hub has none for", async () => {
		const api = createBranchesApi({ env, fetch: (async (u: string) => (String(u).includes("/acme/") ? new Response(JSON.stringify(tree)) : new Response("{}", { status: 404 }))) as typeof fetch });
		const body = await (await api.get(req("?ws=acme,docs"))).json();
		assert.deepEqual(body, { workspaces: { acme: tree, docs: null } });
	});

	it("401s without a bearer or when the hub does, and ignores malformed ids", async () => {
		assert.equal((await createBranchesApi({ env }).get(req("?ws=acme", false))).status, 401);
		const seen: string[] = [];
		const api = createBranchesApi({ env, fetch: (async (u: string) => (seen.push(u), new Response("{}", { status: 401 }))) as typeof fetch });
		assert.equal((await api.get(req("?ws=acme,../x"))).status, 401);
		assert.deepEqual(seen, ["http://hub/v1/workspaces/acme/branches"]);
	});
});
