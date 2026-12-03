import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createConnectionStore, nextConnection, type ConnectionState } from "../../src/shared/app/connection.ts";

const t0 = Date.parse("2026-12-03T10:00:00Z");
const start: ConnectionState = { status: "connecting" };

describe("nextConnection", () => {
	it("goes connected on the first success", () => {
		assert.deepEqual(nextConnection(start, { type: "ok", at: t0 }, 15_000), { status: "connected" });
	});

	it("goes reconnecting on a failure and keeps the time of the first failure", () => {
		const a = nextConnection({ status: "connected" }, { type: "fail", at: t0 }, 15_000);
		assert.deepEqual(a, { status: "reconnecting", since: new Date(t0).toISOString() });
		const b = nextConnection(a, { type: "fail", at: t0 + 5_000 }, 15_000);
		assert.deepEqual(b, a);
	});

	it("goes unreachable once failures last past the threshold, still counting from the first failure", () => {
		const a = nextConnection({ status: "connected" }, { type: "fail", at: t0 }, 15_000);
		const b = nextConnection(a, { type: "fail", at: t0 + 15_000 }, 15_000);
		assert.deepEqual(b, { status: "unreachable", since: new Date(t0).toISOString() });
	});

	it("recovers to connected from unreachable on a success", () => {
		const down: ConnectionState = { status: "unreachable", since: new Date(t0).toISOString() };
		assert.deepEqual(nextConnection(down, { type: "ok", at: t0 + 60_000 }, 15_000), { status: "connected" });
	});

	it("treats the browser going offline as an immediate failure and online as no news", () => {
		const a = nextConnection({ status: "connected" }, { type: "offline", at: t0 }, 15_000);
		assert.equal(a.status, "reconnecting");
		assert.deepEqual(nextConnection(a, { type: "online", at: t0 + 1 }, 15_000), a);
	});
});

describe("createConnectionStore", () => {
	it("notifies subscribers only when the state changes", () => {
		let now = t0;
		const store = createConnectionStore({ unreachableAfterMs: 15_000, now: () => now });
		const seen: string[] = [];
		store.subscribe(() => seen.push(store.get().status));
		store.report("ok");
		store.report("ok");
		now += 1_000;
		store.report("fail");
		now += 20_000;
		store.report("fail");
		assert.deepEqual(seen, ["connected", "reconnecting", "unreachable"]);
	});
});
