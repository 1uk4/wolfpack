import assert from "node:assert/strict";
import { test } from "node:test";
import { restoreTop, takeNote } from "../../../src/systems/thread/views/scroll-note";

const box = { scrollTop: 9000, scrollHeight: 10000, clientHeight: 1000 };

test("a hidden box or a frozen note never overwrites the saved position", () => {
	const saved = { top: 500, bottom: false };
	assert.deepEqual(takeNote(saved, { ...box, scrollTop: 0, clientHeight: 0 }, false), saved);
	assert.deepEqual(takeNote(saved, { ...box, scrollTop: 0 }, true), saved);
	assert.deepEqual(takeNote(saved, box, false), { top: 9000, bottom: true });
});

test("a bottom note restores to the current true bottom, a scrolled-up note to its offset", () => {
	assert.equal(restoreTop({ top: 9000, bottom: true }, { scrollHeight: 10046, clientHeight: 1000 }), 9046);
	assert.equal(restoreTop({ top: 1200, bottom: false }, { scrollHeight: 10046, clientHeight: 1000 }), 1200);
});

test("a box a status row (46px) short of the bottom still counts as at the bottom; 200px short does not", () => {
	assert.equal(takeNote(null, { ...box, scrollTop: 8954 }, false)?.bottom, true);
	assert.equal(takeNote(null, { ...box, scrollTop: 8800 }, false)?.bottom, false);
});
