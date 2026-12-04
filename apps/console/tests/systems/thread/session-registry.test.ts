/** Seam: src/systems/thread/model/session-registry (acquireSession): one live stream per thread however many views hold it. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { acquireSession } from "../../../src/systems/thread/model/session-registry.ts";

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
