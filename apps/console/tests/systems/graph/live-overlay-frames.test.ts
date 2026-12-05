/** The live overlay keeps the frame loop alive while wolves float (the idle drift), so live motion does not die at rest. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LiveOverlay, liveSettingsOf } from "../../../src/systems/graph/views/canvas/live-overlay.ts";

test("with motion always and a wolf on the map the overlay keeps asking for frames; with live off it asks for none", () => {
	const o = new LiveOverlay(() => {});
	o.configure(liveSettingsOf({ live: { enabled: true, motion: "always" } }));
	o.dispatch({ type: "roster", wolves: ["beta"], now: Date.now() });
	assert.equal(o.needsFrames(performance.now()), true);
	o.configure(liveSettingsOf({ live: { enabled: false, motion: "always" } }));
	assert.equal(o.needsFrames(performance.now()), false);
});
