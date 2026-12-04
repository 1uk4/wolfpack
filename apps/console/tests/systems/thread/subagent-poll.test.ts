/** Seam: systems/thread/model createChildPoller: the 5 s child poll, its pause while hidden, and its backoff. Manual scheduler, stub fetch. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { createChildPoller } = await import("../../../src/systems/thread/model/use-subagent-children.ts");

const child = (state: string) => ({ id: `h/sub-${state}`, state }) as never;

function rig(results: Array<unknown[] | Error>) {
	const timers: Array<{ fn: () => void; ms: number; live: boolean }> = [];
	const calls = { fetch: 0 };
	const seen: unknown[][] = [];
	let visible = true;
	let busy = false;
	const poller = createChildPoller({
		fetch: async () => {
			const r = results[Math.min(calls.fetch++, results.length - 1)]!;
			if (r instanceof Error) throw r;
			return r as never;
		},
		onChildren: (c: unknown[]) => seen.push(c),
		schedule: { set: (fn: () => void, ms: number) => { const t = { fn, ms, live: true }; timers.push(t); return t; }, clear: (h: unknown) => { (h as { live: boolean }).live = false; } },
		visible: () => visible,
		busy: () => busy,
	});
	const pending = () => timers.filter((t) => t.live);
	const fire = async () => { const t = pending()[0]!; t.live = false; t.fn(); await new Promise((r) => setTimeout(r, 0)); };
	const flush = () => new Promise((r) => setTimeout(r, 0));
	return { poller, pending, fire, flush, calls, seen, setVisible: (v: boolean) => { visible = v; }, setBusy: (v: boolean) => { busy = v; } };
}

describe("child poll", () => {
	it("polls every 5 s while a child is unsettled and stops once all are settled", async () => {
		const r = rig([[child("running")], [child("running")], [child("done")]]);
		r.poller.start();
		await r.flush();
		assert.equal(r.calls.fetch, 1);
		assert.deepEqual(r.pending().map((t) => t.ms), [5000]);
		await r.fire();
		assert.equal(r.calls.fetch, 2);
		assert.deepEqual(r.pending().map((t) => t.ms), [5000]);
		await r.fire();
		assert.equal(r.calls.fetch, 3);
		assert.equal(r.pending().length, 0);
	});

	it("keeps polling every 5 s while the parent thread is busy, even with no child or all settled, and stops when it idles", async () => {
		const r = rig([[], [child("done")], [child("done")]]);
		r.setBusy(true);
		r.poller.start();
		await r.flush();
		assert.deepEqual(r.pending().map((t) => t.ms), [5000]);
		await r.fire();
		assert.deepEqual(r.pending().map((t) => t.ms), [5000]);
		r.setBusy(false);
		await r.fire();
		assert.equal(r.pending().length, 0);
	});

	it("pauses while the tab is hidden and fetches at once when it shows again", async () => {
		const r = rig([[child("running")]]);
		r.poller.start();
		await r.flush();
		r.setVisible(false);
		r.poller.visibilityChanged();
		assert.equal(r.pending().length, 0);
		r.setVisible(true);
		r.poller.visibilityChanged();
		await r.flush();
		assert.equal(r.calls.fetch, 2);
		assert.equal(r.pending().length, 1);
	});

	it("backs off after errors (5 s, 10 s, 20 s) and resets on success", async () => {
		const e = new Error("down");
		const r = rig([e, e, e, [child("running")]]);
		r.poller.start();
		await r.flush();
		assert.deepEqual(r.pending().map((t) => t.ms), [5000]);
		await r.fire();
		assert.deepEqual(r.pending().map((t) => t.ms), [10000]);
		await r.fire();
		assert.deepEqual(r.pending().map((t) => t.ms), [20000]);
		await r.fire();
		assert.deepEqual(r.pending().map((t) => t.ms), [5000]);
	});

	it("stops re-arming after a failure when the parent is idle and no known child is unsettled", async () => {
		const e = new Error("down");
		const r = rig([[child("done")], e, e]);
		r.poller.start();
		await r.flush();
		r.poller.refresh();
		await r.flush();
		assert.equal(r.calls.fetch, 2);
		assert.equal(r.pending().length, 0);
		r.setBusy(true);
		r.poller.refresh();
		await r.flush();
		// A busy parent keeps retrying, on the backoff (second failure: 10 s).
		assert.deepEqual(r.pending().map((t) => t.ms), [10000]);
	});

	it("refresh fetches now even when everything is settled (turn end)", async () => {
		const r = rig([[child("done")], [child("running")]]);
		r.poller.start();
		await r.flush();
		assert.equal(r.pending().length, 0);
		r.poller.refresh();
		await r.flush();
		assert.equal(r.calls.fetch, 2);
		assert.equal(r.pending().length, 1);
	});
});
