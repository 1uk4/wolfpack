/** Seam: src/systems/thread/model/session-registry (acquireSession): one live stream per thread however many views hold it. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { acquireSession, MAX_CACHED_SESSIONS } from "../../../src/systems/thread/model/session-registry.ts";

const detail = { id: "howler/f1", wolf: "howler", kind: "feature", title: "F", messages: [], busy: false, lastEventId: 1 };

function fakeApi() {
	const watch = { opened: 0, closed: 0 };
	const api = {
		snapshotFirst: true,
		getThread: async () => detail,
		watchThread: async function* (_id: string, o?: { signal?: AbortSignal; onState?: (s: "live") => void }) {
			watch.opened += 1;
			o?.onState?.("live");
			await new Promise<void>((resolve) => {
				if (o?.signal?.aborted) return resolve();
				o?.signal?.addEventListener("abort", () => resolve());
			});
			watch.closed += 1;
		},
	};
	return { api: api as never, watch };
}
const settle = () => new Promise((r) => setTimeout(r, 10));

describe("acquireSession", () => {
	it("two holders of one thread share one session and one stream, closed when the last lets go", async () => {
		const { api, watch } = fakeApi();
		const a = acquireSession(api, "howler/f1");
		const b = acquireSession(api, "howler/f1");
		await settle();
		assert.equal(a.session, b.session);
		assert.equal(watch.opened, 1);
		a.release();
		await settle();
		assert.equal(watch.closed, 0);
		b.release();
		await settle();
		assert.equal(watch.closed, 1);
	});

	it("opens a fresh stream when a thread is acquired again after every holder left", async () => {
		const { api, watch } = fakeApi();
		const a = acquireSession(api, "howler/f1");
		await settle();
		a.release();
		await settle();
		const b = acquireSession(api, "howler/f1");
		await settle();
		assert.equal(watch.opened, 2);
		b.release();
		await settle();
	});

	it("keeps different threads on different sessions", async () => {
		const { api } = fakeApi();
		const a = acquireSession(api, "howler/f1");
		const b = acquireSession(api, "howler/f2");
		assert.notEqual(a.session, b.session);
		a.release();
		b.release();
		await settle();
	});
});

describe("released sessions stay cached", () => {
	const msg = (id: string) => ({ id, role: "user", text: id, at: "" });
	function cachingApi(opens: Array<string | undefined>, getCalls: { n: number }) {
		return {
			snapshotFirst: true,
			getThread: async () => { getCalls.n += 1; return detail; },
			watchThread: async function* (_id: string, o?: { cursor?: string; signal?: AbortSignal; onCursor?: (c: string) => void; onState?: (s: "live") => void }) {
				opens.push(o?.cursor);
				o?.onState?.("live");
				if (o?.cursor === undefined) {
					o?.onCursor?.("b1:5");
					yield { type: "snapshot", thread: { ...detail, messages: [msg("m1")] } };
				} else {
					yield { type: "message", message: msg("m1") }; // replay overlapping the cache
					yield { type: "message", message: msg("m2") };
				}
				await new Promise<void>((r) => { if (o?.signal?.aborted) return r(); o?.signal?.addEventListener("abort", () => r()); });
			},
		};
	}

	it("a revisit shows the cached chat at once and resumes from the saved cursor without duplicating replayed messages", async () => {
		const opens: Array<string | undefined> = [];
		const calls = { n: 0 };
		const api = cachingApi(opens, calls) as never;
		const a = acquireSession(api, "howler/c1");
		await settle();
		a.release();
		const b = acquireSession(api, "howler/c1");
		assert.equal(b.session, a.session);
		assert.deepEqual(b.session.getSnapshot().messages.map((m) => m.id), ["m1"]);
		assert.notEqual(b.session.getSnapshot().thread, null);
		await settle();
		assert.deepEqual(opens, [undefined, "b1:5"]);
		assert.deepEqual(b.session.getSnapshot().messages.map((m) => m.id), ["m1", "m2"]);
		b.release();
		await settle();
	});

	it("drops the least recently released beyond the cap and never one a view holds", async () => {
		const { api } = fakeApi();
		const held = acquireSession(api, "howler/held");
		const first = acquireSession(api, "howler/x0");
		first.release();
		for (let i = 1; i <= MAX_CACHED_SESSIONS; i++) acquireSession(api, `howler/x${i}`).release();
		assert.notEqual(acquireSession(api, "howler/x0").session, first.session);
		assert.equal(acquireSession(api, "howler/held").session, held.session);
		assert.equal(acquireSession(api, `howler/x${MAX_CACHED_SESSIONS}`).session, acquireSession(api, `howler/x${MAX_CACHED_SESSIONS}`).session);
		await settle();
	});
});
