/**
 * Pack Keys API (work-wolfpack-6EmU8pu): createKeysApi behind the real owner gate, hub faked at fetch.
 * Seams: GET machines (inventory + machine keys merged), POST key ack. Commands go through the Machines route (machines-api.test.ts).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createHealthApi } from "../../../src/server/pack/health-api.ts";
import { createKeysApi } from "../../../src/server/pack/keys-api.ts";
import { createSessionWitness } from "../../../src/server/thread/session-witness.ts";

function setup(routes: Record<string, { status: number; body: unknown }>) {
	const calls: { method: string; url: string; body: unknown }[] = [];
	const hubFetch = (async (url: string, init?: RequestInit) => {
		calls.push({ method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
		const path = new URL(url).pathname;
		const r = routes[path] ?? { status: 404, body: {} };
		return Response.json(r.body, { status: r.status });
	}) as unknown as typeof fetch;
	const witness = createSessionWitness({ file: undefined });
	const gateApi = createHealthApi({ checkToken: async (t: string) => (t === "owner" ? "accepted" : "rejected"), witness } as unknown as Parameters<typeof createHealthApi>[0]);
	const api = createKeysApi({ gate: (req) => gateApi.gate(req, "key change"), env: { WOLFPACK_HUB_URL: "http://hub.test:3150", WOLFPACK_HUB_TOKEN: "op" }, fetch: hubFetch });
	return { api, calls };
}
const req = (method: string, body?: unknown, token: string | null = "owner") =>
	new Request("http://c/x", { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });

/** The hub's GET /v1/presence answer for a flat list of services (what the old inventory listed). A workerd older than its TTL is an offline machine. */
const presenceOf = (entries: Record<string, any>[]) => ({
	machines: entries.filter((e) => e.kind === "workerd").map((w) => ({ id: w.id, machine: w.machine, link: w.ageS > 90 ? "offline" : "online", at: 0, ageS: w.ageS, versions: {}, entries: entries.filter((e) => e.machine === w.machine && (e.kind === "workerd" || e.kind === "wolfd")).map(({ ageS: _a, ...e }) => e) })),
	wolves: [],
	consoles: entries.filter((e) => e.kind === "console").map(({ ageS: _a, ...e }) => ({ machine: e.machine, id: e.id, ageS: 2, versions: {}, entry: e })),
	hub: { machine: "my-hub", entry: entries.find((e) => e.kind === "hubd") ?? { machine: "my-hub", kind: "hubd", id: "hubd" } },
});

describe("Pack keys API", () => {
	it("merges inventory key presence with the hub's machine public keys; never carries a value", async () => {
		const { api } = setup({
			"/v1/presence": { status: 200, body: presenceOf([{ machine: "my-hub", kind: "workerd", id: "my-hub-wolves", ageS: 1, keys: [{ slot: "anthropic", present: true, masked: "••••abcd", source: "pack", shadowsEnv: true }] }]) },
			"/v1/machines/keys": { status: 200, body: { keys: { "my-hub-wolves": { pubkey: "PK", fingerprint: "fp1", changed: true } } } },
		});
		const res = await api.machines(req("GET"));
		assert.equal(res.status, 200);
		const body = (await res.json()) as { machines: Record<string, unknown>[] };
		assert.deepEqual(body.machines, [{ hostId: "my-hub-wolves", machine: "my-hub", online: true, canSetKeys: true, midReply: [], wolves: [], servesConsole: false, pubkey: "PK", fingerprint: "fp1", keyChanged: true, slots: [{ slot: "anthropic", present: true, masked: "••••abcd", source: "pack", shadowsEnv: true }] }]);
	});

	it("takes midReply from busy wolfds, servesConsole from a console entry on the same machine, and online from the report age", async () => {
		const { api } = setup({
			"/v1/presence": {
				status: 200,
				body: presenceOf([
					{ machine: "my-hub", kind: "workerd", id: "my-hub-wolves", ageS: 1, keys: [] },
					{ machine: "my-hub", kind: "wolfd", id: "alpha", parent: "my-hub-wolves", ageS: 1, busy: true, transport: "subscription" },
					{ machine: "my-hub", kind: "wolfd", id: "idle", parent: "my-hub-wolves", ageS: 1, transport: "api" },
					{ machine: "my-hub", kind: "wolfd", id: "old", parent: "my-hub-wolves", ageS: 1 },
					{ machine: "my-hub", kind: "console", id: "c1", ageS: 2 },
					{ machine: "gone", kind: "workerd", id: "gone-wolves", ageS: 500, keys: [] },
				]),
			},
			"/v1/machines/keys": { status: 200, body: { keys: {} } },
		});
		const body = (await (await api.machines(req("GET"))).json()) as { machines: { hostId: string; midReply?: string[]; servesConsole?: boolean; online: boolean }[] };
		const sfo = body.machines.find((m) => m.hostId === "my-hub-wolves")!;
		assert.deepEqual(sfo.midReply, ["alpha"]);
		// A wolf that reports no transport is treated as subscription: the metered key is never assumed for it.
		assert.deepEqual((sfo as { wolves?: unknown }).wolves, [{ name: "alpha", transport: "subscription" }, { name: "idle", transport: "api" }, { name: "old", transport: "subscription" }]);
		assert.equal(sfo.servesConsole, true);
		assert.equal(sfo.online, true);
		// A machine whose link is down (the hub lists it offline) is not in the list the panel gets, as before.
		assert.equal(body.machines.some((m) => m.hostId === "gone-wolves"), false);
	});

	it("puts the hub's memory transport on the machine that hosts hubd, and leaves other machines without it", async () => {
		const { api } = setup({
			"/v1/presence": {
				status: 200,
				body: presenceOf([
					{ machine: "my-hub", kind: "hubd", id: "hubd", memoryTransport: "subscription" },
					{ machine: "my-hub", kind: "workerd", id: "my-hub-wolves", ageS: 1, keys: [] },
					{ machine: "mac", kind: "workerd", id: "mac-wolves", ageS: 1, keys: [] },
				]),
			},
			"/v1/machines/keys": { status: 200, body: { keys: {} } },
		});
		const body = (await (await api.machines(req("GET"))).json()) as { machines: { hostId: string; hubMemory?: string }[] };
		assert.equal(body.machines.find((m) => m.hostId === "my-hub-wolves")!.hubMemory, "subscription");
		assert.equal("hubMemory" in body.machines.find((m) => m.hostId === "mac-wolves")!, false);
	});

	it("says whether this console relays through the hub and which machine it runs on, so the Wolves section knows which wolves it can reach", async () => {
		const routes = { "/v1/presence": { status: 200, body: presenceOf([]) }, "/v1/machines/keys": { status: 200, body: { keys: {} } } };
		const mk = (env: Record<string, string>) => {
			const witness = createSessionWitness({ file: undefined });
			const gateApi = createHealthApi({ checkToken: async () => "accepted", witness } as unknown as Parameters<typeof createHealthApi>[0]);
			const hubFetch = (async (url: string) => Response.json(routes[new URL(url).pathname as keyof typeof routes].body)) as unknown as typeof fetch;
			return createKeysApi({ gate: (r) => gateApi.gate(r, "key change"), env: { WOLFPACK_HUB_URL: "http://hub.test:3150", WOLFPACK_HUB_TOKEN: "op", WOLFPACK_MACHINE: "Mac.local", ...env }, fetch: hubFetch });
		};
		const reach = async (env: Record<string, string>) => ((await (await mk(env).machines(req("GET"))).json()) as { console: unknown }).console;
		assert.deepEqual(await reach({}), { relay: true, machine: "mac" });
		assert.deepEqual(await reach({ WOLFPACK_API_URL: "http://127.0.0.1:7141" }), { relay: false, machine: "mac" });
	});

	it("works on a console with a hub URL but no hub token, calling the hub with the caller's bearer", async () => {
		const seen: (string | null)[] = [];
		const hubFetch = (async (url: string, init?: RequestInit) => {
			seen.push(new Headers(init?.headers).get("authorization"));
			return Response.json(new URL(url).pathname === "/v1/presence" ? presenceOf([]) : { keys: {} });
		}) as unknown as typeof fetch;
		const gateApi = createHealthApi({ checkToken: async (t: string) => (t === "browser-fake" ? "accepted" : "rejected"), witness: createSessionWitness({ file: undefined }) } as unknown as Parameters<typeof createHealthApi>[0]);
		const api = createKeysApi({ gate: (r) => gateApi.gate(r, "key change"), env: { WOLFPACK_HUB_URL: "http://hub.test:3150" }, fetch: hubFetch });
		const res = await api.machines(req("GET", undefined, "browser-fake"));
		assert.equal(res.status, 200);
		assert.equal((await api.ack(req("POST", { fingerprint: "ff00" }, "browser-fake"), "box")).status, 200);
		assert.deepEqual(seen, ["Bearer browser-fake", "Bearer browser-fake", "Bearer browser-fake"]);
	});

	it("passes the hub's owner-only 403 through as the error text, hub called once", async () => {
		const { api, calls } = setup({ "/v1/machines/box/key/ack": { status: 403, body: { code: "forbidden", message: "only an owner device can do this" } } });
		const res = await api.ack(req("POST", { fingerprint: "ff00" }), "box");
		assert.equal(res.status, 403);
		assert.equal(((await res.json()) as { error: string }).error, "only an owner device can do this");
		assert.equal(calls.length, 1);
	});

	it("forwards the fingerprint being accepted to the hub's ack, and passes its 409 through", async () => {
		const { api, calls } = setup({ "/v1/machines/box/key/ack": { status: 409, body: { code: "conflict" } } });
		const res = await api.ack(req("POST", { fingerprint: "ff00" }), "box");
		assert.equal(res.status, 409);
		assert.deepEqual(calls[0]!.body, { fingerprint: "ff00" });
		assert.equal((await api.ack(req("POST", { fingerprint: "ff00" }, null), "box")).status, 401);
	});
});
