/** The activity api: history load outcomes by hub answer, and the presence source's retry rules. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PresenceSnapshot } from "@wolfpack/protocol";
import { loadHistory, createPresenceSource, retryDelayMs } from "../../../src/systems/activity/api/index.ts";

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

describe("presence source", () => {
	function rig(answers: (() => Promise<PresenceSnapshot>)[]) {
		const timers: { fn: () => void; ms: number; live: boolean }[] = [];
		const got: number[] = [];
		let wake: (() => void) | undefined;
		let i = 0;
		const src = createPresenceSource({
			load: () => answers[Math.min(i++, answers.length - 1)]!(),
			onSnapshot: (s) => got.push(s.at),
			schedule: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return () => { t.live = false; }; },
			wake: (fn) => { wake = fn; return () => { wake = undefined; }; },
		});
		const flush = () => new Promise<void>((r) => setImmediate(r));
		return { src, timers, got, wake: () => wake?.(), flush, calls: () => i };
	}

	it("seeds once with the snapshot", async () => {
		const r = rig([async () => snap(5)]);
		r.src.start();
		await r.flush();
		assert.deepEqual(r.got, [5]);
		assert.equal(r.timers.length, 0);
	});
	it("retries a failing read with a doubling delay capped at 2 minutes", async () => {
		const r = rig([async () => { throw fail(503); }]);
		r.src.start();
		for (let n = 0; n < 9; n++) {
			await r.flush();
			const t = r.timers.filter((x) => x.live).at(-1)!;
			t.live = false;
			t.fn();
		}
		assert.deepEqual(r.timers.map((t) => t.ms), [1000, 2000, 4000, 8000, 16000, 32000, 64000, 120000, 120000]);
		assert.equal(retryDelayMs(0), 1000);
		assert.equal(retryDelayMs(20), 120000);
	});
	it("a 403 or 404 means no activity here: no retry, no error; a 401 stops too (the shell signs out)", async () => {
		for (const status of [403, 404, 401]) {
			const r = rig([async () => { throw fail(status); }]);
			r.src.start();
			await r.flush();
			assert.equal(r.timers.length, 0, `status ${status}`);
			assert.deepEqual(r.got, []);
		}
	});
	it("reads again when the browser comes back online or the tab is focused, and stop cancels the retry", async () => {
		const r = rig([async () => { throw fail(503); }, async () => snap(9)]);
		r.src.start();
		await r.flush();
		assert.equal(r.timers.filter((t) => t.live).length, 1);
		r.wake();
		await r.flush();
		assert.deepEqual(r.got, [9]);
		assert.equal(r.timers.filter((t) => t.live).length, 0); // the pending retry was cancelled by the successful read
		r.src.stop();
		r.wake();
		await r.flush();
		assert.equal(r.calls(), 2);
	});
});
