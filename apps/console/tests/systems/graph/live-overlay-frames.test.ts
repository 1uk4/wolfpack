/** The live overlay keeps the frame loop alive while wolves float (the idle drift), so live motion does not die at rest. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isMotionReduced } from "../../../src/systems/graph/model/live/motion-mode.ts";
import { LiveOverlay, liveSettingsOf } from "../../../src/systems/graph/views/canvas/live-overlay.ts";

test("with motion on and a wolf on the map the overlay keeps asking for frames; with live off it asks for none", () => {
	const o = new LiveOverlay(() => {});
	o.configure(liveSettingsOf({ live: { enabled: true, motion: "on" } }));
	o.dispatch({ type: "roster", wolves: ["beta"], now: Date.now() });
	assert.equal(o.needsFrames(performance.now()), true);
	o.configure(liveSettingsOf({ live: { enabled: false, motion: "on" } }));
	assert.equal(o.needsFrames(performance.now()), false);
});

test("a hidden tab asks for no frames; the OS reduce-motion switch does not change that the Motion setting decides", () => {
	const o = new LiveOverlay(() => {});
	o.configure(liveSettingsOf({ live: { enabled: true, motion: "on" } }));
	o.dispatch({ type: "roster", wolves: ["beta"], now: Date.now() });
	const g = globalThis as { document?: unknown };
	const prev = g.document;
	g.document = { hidden: true, addEventListener() {}, removeEventListener() {} };
	try {
		assert.equal(o.needsFrames(performance.now()), false);
	} finally {
		g.document = prev;
	}
	assert.equal(isMotionReduced("on"), false);
	assert.equal(isMotionReduced("off"), true);
});
