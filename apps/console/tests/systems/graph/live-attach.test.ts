import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createEventHub, type OpenArgs } from "../../../src/shared/events/hub.ts";
import { attachLiveOverlay, type OverlayHost } from "../../../src/systems/graph/views/live-attach.ts";
import type { LiveOverlay } from "../../../src/systems/graph/views/canvas/live-overlay.ts";
import { DEFAULT_RENDER_SETTINGS } from "../../../src/systems/graph/model/render-settings.ts";

/** One SSE connection the test feeds by hand; every open() is recorded. */
function fakeStream() {
	const opens: OpenArgs[] = [];
	const pushes: Array<(ev: unknown) => void> = [];
	const open = (a: OpenArgs): AsyncIterable<unknown> => {
		opens.push(a);
		const queue: unknown[] = [];
		let wake: (() => void) | undefined;
		pushes.push((ev) => { queue.push(ev); wake?.(); });
		return {
			async *[Symbol.asyncIterator]() {
				for (;;) {
					while (queue.length === 0) await new Promise<void>((r) => { wake = r; a.signal.addEventListener("abort", () => r(), { once: true }); });
					if (a.signal.aborted) return;
					yield queue.shift();
				}
			},
		};
	};
	return { open, opens, pushes };
}

function stubRenderer() {
	const calls = { redraws: 0, overlay: undefined as LiveOverlay | null | undefined, saved: undefined as ReadonlyMap<string, { x: number; y: number }> | undefined };
	const host: OverlayHost = {
		setOverlay: (o) => { calls.overlay = o; },
		// Like the renderer: the saved places go on to the attached overlay.
		setSavedWolves: (m) => { calls.saved = m; calls.overlay?.setSavedPositions(m); },
		requestRedraw: () => { calls.redraws++; },
	};
	return { host, calls };
}

const frame = (verb: string) => ({
	type: "pack.activity",
	at: "t",
	event: { v: 1, id: `e-${verb}`, pack: "p", ts: Date.now(), ttlMs: 60_000, actor: { kind: "thread", wolf: "alpha", threadId: "t1" }, verb },
});
const wait = () => new Promise((r) => setTimeout(r, 10));
const input = (host: OverlayHost, hub: ReturnType<typeof createEventHub>, over: Partial<Parameters<typeof attachLiveOverlay>[0]> = {}) => ({
	renderer: host,
	hub,
	settings: DEFAULT_RENDER_SETTINGS,
	privateView: false,
	wolves: [{ name: "alpha", machine: null, workspaces: [] }],
	threads: [],
	stored: {},
	persist: () => {},
	...over,
});

describe("live overlay attachment", () => {
	it("subscribes to pack.activity through the hub (asking for activity frames) while attached, feeds frames to the overlay and stops asking when detached", async () => {
		const s = fakeStream();
		const hub = createEventHub({ open: s.open });
		const r = stubRenderer();
		const att = attachLiveOverlay(input(r.host, hub));
		assert.ok(r.calls.overlay);
		assert.equal(s.opens.at(-1)!.activity, true);
		const before = r.calls.redraws;
		s.pushes[0]!(frame("thread-active"));
		await wait();
		assert.ok(r.calls.redraws > before, "a live frame asks the renderer for a redraw");
		att.stop();
		assert.equal(r.calls.overlay, null);
		assert.deepEqual(hub.activeTopics(), []);
		hub.close();
	});

	it("a floating home wolf starts at its saved place, and at its den slot when nothing is saved", async () => {
		const g = globalThis as unknown as { Path2D?: unknown };
		g.Path2D = class {};
		const host = { nodePos: () => null, hasNode: () => false, nodeColor: () => undefined, center: () => ({ x: 0, y: 0 }), colors: { node: "#888", edge: "#444", label: "#fff", hoverText: "#fff" }, fontFamily: "sans-serif" };
		const settle = async (stored: Record<string, { x: number; y: number }>) => {
			const hub = createEventHub({ open: fakeStream().open });
			const r = stubRenderer();
			const att = attachLiveOverlay(input(r.host, hub, { stored }));
			const o = r.calls.overlay!;
			o.dispatch({ type: "event", event: frame("thread-active").event as never, now: Date.now() });
			for (let i = 0; i < 2; i++) o.step(i * 16, 0.016, host, 1);
			const w = o.items(host, 1, 2 * 16).find((x) => x.kind === "wolf")!;
			att.stop();
			hub.close();
			return { x: w.x, y: w.y };
		};
		try {
			const saved = await settle({ "home:alpha": { x: 300, y: 200 } });
			const fresh = await settle({});
			assert.ok(Math.hypot(saved.x - 300, saved.y - 200) < 40, `near its saved place (${saved.x}, ${saved.y})`);
			assert.ok(Math.hypot(fresh.x - 300, fresh.y - 200) > 100, `not there when nothing was saved (${fresh.x}, ${fresh.y})`);
		} finally {
			delete g.Path2D;
		}
	});

	it("seeds the overlay with the presence snapshot on attach and again after a resync, so wolves already mid-thread show at once, each in its own palette colour (work-wolfpack-Oc7PlBj)", async () => {
		const g = globalThis as unknown as { Path2D?: unknown };
		g.Path2D = class {};
		const host = { nodePos: () => null, hasNode: () => false, nodeColor: () => undefined, center: () => ({ x: 0, y: 0 }), colors: { node: "#888", edge: "#444", label: "#fff", hoverText: "#fff" }, fontFamily: "sans-serif" };
		const entry = (wolf: string) => ({ expiresAt: Date.now() + 60_000, event: { v: 1, id: `s-${wolf}`, pack: "p", ts: Date.now() - 1000, ttlMs: 60_000, actor: { kind: "thread", wolf, threadId: `${wolf}/t1` }, verb: "thread-active" } });
		let snap: unknown = { v: 1, pack: "p", at: Date.now(), wolves: [], subagents: [], owner: [], threads: [entry("alpha"), entry("beta")] };
		const s = fakeStream();
		const hub = createEventHub({ open: s.open });
		const r = stubRenderer();
		try {
			const att = attachLiveOverlay(input(r.host, hub, { presence: async () => snap as never, wolves: [{ name: "alpha", machine: null, workspaces: [] }, { name: "beta", machine: null, workspaces: [] }] }));
			await wait();
			const o = r.calls.overlay!;
			for (let i = 0; i < 2; i++) o.step(i * 16, 0.016, host, 1);
			const wolves = o.items(host, 1, 2 * 16).filter((x) => x.kind === "wolf");
			assert.deepEqual(wolves.map((w) => [w.wolf, w.working]).sort(), [["alpha", true], ["beta", true]]);
			assert.notEqual(wolves[0]!.color, wolves[1]!.color);
			assert.match(wolves[0]!.color, /^#[0-9a-f]{6}$/i);
			// A resync drops what the overlay knew; the next snapshot puts it back.
			snap = { v: 1, pack: "p", at: Date.now(), wolves: [], subagents: [], owner: [], threads: [entry("alpha")] };
			s.pushes[0]!({ type: "stream.resync" });
			await wait();
			for (let i = 2; i < 4; i++) o.step(i * 16, 0.016, host, 1);
			assert.equal(o.items(host, 1, 4 * 16).find((x) => x.kind === "wolf" && x.wolf === "alpha")?.working, true);
			att.stop();
		} finally {
			delete g.Path2D;
			hub.close();
		}
	});

	it("a presence read that fails is read again when the browser comes back online (work-wolfpack-Oc7PlBj)", async () => {
		const g = globalThis as unknown as { window?: unknown; Path2D?: unknown };
		const win = new EventTarget();
		g.window = win;
		g.Path2D = class {};
		let reads = 0;
		const hub = createEventHub({ open: fakeStream().open });
		const r = stubRenderer();
		try {
			const att = attachLiveOverlay(input(r.host, hub, { presence: async () => { reads++; if (reads === 1) throw Object.assign(new Error("down"), { status: 503 }); return { v: 1, pack: "p", at: Date.now(), wolves: [], subagents: [], owner: [], threads: [] } as never; } }));
			await wait();
			assert.equal(reads, 1);
			win.dispatchEvent(new Event("online"));
			await wait();
			assert.equal(reads, 2);
			att.stop();
		} finally {
			delete g.window;
			delete g.Path2D;
			hub.close();
		}
	});

	it("hands the saved home and feature positions to the renderer and leaves other ids out", () => {
		const hub = createEventHub({ open: fakeStream().open });
		const r = stubRenderer();
		const att = attachLiveOverlay(input(r.host, hub, { stored: { "home:alpha": { x: 1, y: 2 }, "ent:x": { x: 9, y: 9 }, "feature:f1": { x: 3, y: 4 } } }));
		assert.deepEqual([...r.calls.saved!.entries()].sort(), [["feature:f1", { x: 3, y: 4 }], ["home:alpha", { x: 1, y: 2 }]]);
		att.stop();
		hub.close();
	});
});
