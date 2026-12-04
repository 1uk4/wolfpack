/** Activity history proxy (work-wolfpack-vIPcNeB): the page's query goes to the hub's /v1/activity/history with the caller's own bearer. Hub faked at fetch. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createActivityHistoryApi } from "../../../src/server/pack/activity-history-api.ts";

const env = { WOLFPACK_HUB_URL: "http://hub.test:3150/" };
const req = (qs: string, token: string | null = "dev-token") => new Request(`http://c/api/activity/history?${qs}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("activity history API", () => {
	it("maps ?target= to targetKind/targetId, forwards the filters with the caller's bearer, and returns the hub page", async () => {
		const calls: { url: string; auth: string | null }[] = [];
		const row = { source: "work", id: "r1", ts: 5, verb: "shipped" }
		const page = { items: [row], next: "c2" };
		const fetchStub = (async (url: string, init: RequestInit) => {
			calls.push({ url, auth: new Headers(init.headers).get("authorization") });
			return Response.json(page);
		}) as unknown as typeof fetch;
		const res = await createActivityHistoryApi({ env, fetch: fetchStub }).get(req("target=work:Ab12&verb=shipped&limit=50&bogus=1"));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { rows: [row], nextCursor: "c2" });
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.auth, "Bearer dev-token");
		const u = new URL(calls[0]!.url);
		assert.equal(u.origin + u.pathname, "http://hub.test:3150/v1/activity/history");
		assert.deepEqual(Object.fromEntries(u.searchParams), { targetKind: "work-item", targetId: "Ab12", verb: "shipped", limit: "50" });
	});

	it("answers 401 with the hub-auth header without a bearer or on a hub 401, 503 when no hub is set, and passes a hub 403 through", async () => {
		const stub = (status: number) => (async () => new Response("{}", { status })) as unknown as typeof fetch;
		const noBearer = await createActivityHistoryApi({ env, fetch: stub(200) }).get(req("", null));
		assert.equal(noBearer.status, 401);
		assert.equal(noBearer.headers.get("X-Wolfpack-Hub-Auth"), "required");
		assert.equal((await createActivityHistoryApi({ env, fetch: stub(401) }).get(req(""))).status, 401);
		assert.equal((await createActivityHistoryApi({ env: {}, fetch: stub(200) }).get(req(""))).status, 503);
		assert.equal((await createActivityHistoryApi({ env, fetch: stub(403) }).get(req(""))).status, 403);
	});
});
