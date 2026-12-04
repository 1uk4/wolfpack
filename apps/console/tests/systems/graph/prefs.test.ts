import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGraphPrefs, mergePositionsPref, mergeRenderSettings, type PrefsLike } from "../../../src/systems/graph/api/prefs.ts";
import { DEFAULT_RENDER_SETTINGS } from "../../../src/systems/graph/model/render-settings.ts";

/** An in-memory hub prefs: `reads` can be made to fail, and every write is recorded. */
function fakePrefs(initial: Record<string, unknown> = {}) {
	const data = new Map(Object.entries(initial));
	const writes: Array<[string, unknown]> = [];
	let failReads = 0;
	let release: (() => void) | null = null;
	let gate: Promise<void> | null = null;
	const prefs: PrefsLike = {
		async read<T>(key: string) {
			if (gate) await gate;
			if (failReads > 0) { failReads--; throw new TypeError("offline"); }
			return { value: (data.get(key) ?? null) as T | null };
		},
		async write(key, value) { writes.push([key, value]); data.set(key, value); },
	};
	return {
		prefs, writes, data,
		failNextReads: (n: number) => { failReads = n; },
		holdReads: () => { gate = new Promise<void>((r) => { release = r; }); },
		releaseReads: () => { release?.(); gate = null; },
	};
}

describe("graph prefs", () => {
	it("a depArrows toggle keeps the stored live settings and keys this build does not know", async () => {
		const f = fakePrefs({ "console.render-settings": { sizeUnits: "world", depArrows: true, live: { intensity: 4, trailSec: 90 }, futureKey: 7 } });
		const g = createGraphPrefs(f.prefs);
		assert.equal(await g.changeRenderSettings((cur) => ({ ...cur, depArrows: false })), true);
		const out = f.data.get("console.render-settings") as Record<string, unknown> & { live: Record<string, unknown> };
		assert.equal(out.depArrows, false);
		assert.equal(out.futureKey, 7);
		assert.equal(out.live.intensity, 4);
		assert.equal(out.live.trailSec, 90);
	});

	it("mergeRenderSettings lays the new values over the stored ones, field by field in live", () => {
		const out = mergeRenderSettings({ live: { intensity: 4, enabled: true }, extra: 1 }, { ...DEFAULT_RENDER_SETTINGS, live: { ...DEFAULT_RENDER_SETTINGS.live, enabled: false } });
		assert.equal((out.live as Record<string, unknown>).enabled, false);
		assert.equal((out.live as Record<string, unknown>).intensity, DEFAULT_RENDER_SETTINGS.live.intensity);
		assert.equal(out.extra, 1);
	});

	it("positions committed before the read lands wait, then merge with the stored map and camera", async () => {
		const f = fakePrefs({ "console.graph-positions": { positions: { "ent:old": { x: 1, y: 2 } }, camera: { k: 2, x: 3, y: 4 } } });
		f.holdReads();
		const g = createGraphPrefs(f.prefs);
		const pending = g.commitPositions({ "ent:new": { x: 10.4, y: -5.6 } });
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(f.writes.length, 0);
		f.releaseReads();
		assert.equal(await pending, true);
		assert.deepEqual(f.data.get("console.graph-positions"), { positions: { "ent:old": { x: 1, y: 2 }, "ent:new": { x: 10, y: -6 } }, camera: { k: 2, x: 3, y: 4 } });
	});

	it("a slow load racing a commit shares its read, so the late answer cannot overwrite what the commit wrote", async () => {
		const key = "console.graph-positions";
		const data = new Map<string, unknown>([[key, { positions: { "ent:old": { x: 1, y: 2 } }, camera: null }]]);
		let reads = 0;
		let release: () => void = () => {};
		const slow = new Promise<void>((r) => { release = r; });
		const prefs: PrefsLike = {
			async read<T>(k: string) {
				const snapshot = data.get(k);
				if (reads++ === 0) await slow; // only the first read is slow, and it answers with what the hub held when it started
				return { value: (snapshot ?? null) as T | null };
			},
			async write(k, v) { data.set(k, v); },
		};
		const g = createGraphPrefs(prefs);
		const loading = g.loadPositions();
		const first = g.commitPositions({ "ent:a": { x: 0, y: 0 } });
		await new Promise((r) => setTimeout(r, 10)); // a second read, if one were started, answers now
		release();
		await loading;
		assert.equal(await first, true);
		assert.equal(await g.commitPositions({ "ent:b": { x: 5, y: 5 } }), true);
		assert.deepEqual(Object.keys((data.get(key) as { positions: object }).positions).sort(), ["ent:a", "ent:b", "ent:old"]);
	});

	it("a failed read writes nothing, so an empty map never replaces the stored one; the next commit reads again and merges", async () => {
		const f = fakePrefs({ "console.graph-positions": { positions: { "ent:old": { x: 1, y: 2 } }, camera: null } });
		f.failNextReads(1);
		const g = createGraphPrefs(f.prefs);
		assert.equal(await g.commitPositions({ "ent:a": { x: 0, y: 0 } }), false);
		assert.equal(f.writes.length, 0);
		assert.equal(await g.commitPositions({ "ent:b": { x: 5, y: 5 } }), true);
		assert.deepEqual(Object.keys((f.data.get("console.graph-positions") as { positions: object }).positions).sort(), ["ent:b", "ent:old"]);
	});

	it("reads the old plain position map as the positions, and keeps the camera when only positions change", () => {
		const out = mergePositionsPref({ "ent:a": { x: 1, y: 1 } }, { positions: { "work:b": { x: 2, y: 2 } } });
		assert.deepEqual(out, { positions: { "ent:a": { x: 1, y: 1 }, "work:b": { x: 2, y: 2 } }, camera: null });
	});

	it("keeps the positions key under the hub's 32 KB cap by dropping the oldest ids", () => {
		const many: Record<string, { x: number; y: number }> = {};
		for (let i = 0; i < 2000; i++) many[`ent:node-${i}`] = { x: i, y: i };
		const out = mergePositionsPref(null, { positions: many });
		assert.ok(JSON.stringify(out).length <= 30_000);
		assert.ok("ent:node-1999" in out.positions);
		assert.equal("ent:node-0" in out.positions, false);
	});
});
