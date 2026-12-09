/** A home wolf dropped by the owner stays pinned where it was dropped (also after a reload) until it is released. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LiveOverlay, type OverlayHost } from "../../../src/systems/graph/views/canvas/live-overlay.ts";

(globalThis as { Path2D?: unknown }).Path2D ??= class {};

type Batch = Record<string, { x: number; y: number }>;
const host: OverlayHost = {
	nodePos: () => null, hasNode: () => false, nodeColor: () => undefined, center: () => ({ x: 0, y: 0 }), extentRadius: () => 1000,
	colors: { node: "#888888", edge: "#444444", label: "#cccccc", hoverText: "#ffffff" }, fontFamily: "sans-serif",
};

function rig(saved?: Batch) {
	const o = new LiveOverlay(() => {});
	const batches: Batch[] = [];
	o.onPersist = (b) => batches.push(b);
	if (saved) o.setSavedPositions(new Map(Object.entries(saved)));
	let wall = 1_800_000_000_000;
	let t = 1000;
	o.dispatch({ type: "roster", wolves: ["alpha"], now: wall });
	const frames = (n: number) => { for (let i = 0; i < n; i++) { wall += 16; t += 16; o.step(t, 0.016, host, 0.5); } };
	const wolf = () => o.items(host, 0.5, wall).find((it) => it.kind === "wolf")!;
	return { o, batches, frames, wolf };
}
const withClock = <T>(fn: () => T): T => {
	const real = Date.now;
	let wall = 1_800_000_000_000;
	Date.now = () => (wall += 16);
	try { return fn(); } finally { Date.now = real; }
};

test("a dropped home wolf stays exactly where it was dropped; the float no longer moves it", () => withClock(() => {
	const { o, frames, wolf } = rig();
	frames(5);
	assert.equal(o.grab(wolf()), true);
	o.dragTo(500, 400);
	o.drop();
	frames(600);
	assert.deepEqual([wolf().x, wolf().y], [500, 400]);
}));

test("the pin is saved with the position and a reloaded wolf starts pinned there", () => withClock(() => {
	const a = rig();
	a.frames(5);
	a.o.grab(a.wolf());
	a.o.dragTo(500, 400);
	a.o.drop();
	const saved = Object.assign({}, ...a.batches) as Batch;
	assert.deepEqual(saved["home:alpha"], { x: 500, y: 400 });
	assert.deepEqual(saved["homepin:alpha"], { x: 1, y: 0 });
	const b = rig(saved);
	b.frames(600);
	assert.deepEqual([b.wolf().x, b.wolf().y], [500, 400]);
}));

test("unpinning a home wolf lets it float again and saves the release", () => withClock(() => {
	const { o, batches, frames, wolf } = rig();
	frames(5);
	o.grab(wolf());
	o.dragTo(500, 400);
	o.drop();
	o.unpin(wolf());
	frames(600);
	assert.ok(Math.hypot(wolf().x - 500, wolf().y - 400) > 50, "floated away from the drop point");
	assert.deepEqual(Object.assign({}, ...batches)["homepin:alpha"], { x: 0, y: 0 });
}));
