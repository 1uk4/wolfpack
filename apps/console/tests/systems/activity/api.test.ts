/** The activity api: history load outcomes by hub answer. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadHistory } from "../../../src/systems/activity/api/index.ts";

const fail = (status: number) => Object.assign(new Error(`http ${status}`), { status });
const clientOf = (history: (a: unknown) => Promise<unknown>) => ({ api: { activity: { history } } }) as unknown as Parameters<typeof loadHistory>[0];
const snap = (at: number): PresenceSnapshot => ({ v: 1, pack: "p", at, wolves: [], threads: [], subagents: [], owner: [] }) as PresenceSnapshot;

describe("loadHistory", () => {
	it("passes the query to activity.history and returns the page", async () => {
		const seen: unknown[] = [];
		const out = await loadHistory(clientOf(async (a) => (seen.push(a), { rows: [{ id: "a" }], nextCursor: "c2" })), { verb: "shipped", cursor: "c1" });
		assert.deepEqual(seen, [{ query: { verb: "shipped", cursor: "c1" } }]);
		assert.deepEqual(out, { kind: "page", rows: [{ id: "a" }], nextCursor: "c2" });
	});
	it("a 403 or 404 is an empty list, a 401 is the signed-out path, anything else throws", async () => {
		assert.deepEqual(await loadHistory(clientOf(async () => { throw fail(403); }), {}), { kind: "empty" });
		assert.deepEqual(await loadHistory(clientOf(async () => { throw fail(404); }), {}), { kind: "empty" });
		assert.deepEqual(await loadHistory(clientOf(async () => { throw fail(401); }), {}), { kind: "signed-out" });
		await assert.rejects(loadHistory(clientOf(async () => { throw fail(500); }), {}), /http 500/);
	});
});

