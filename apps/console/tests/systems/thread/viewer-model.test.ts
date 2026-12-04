/** Pure viewer model: frame descriptor validation (TH-20.29/30), width clamp (TH-22.1), viz key (TH-22.7), host kinds (TH-22.4). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseFrameDescriptor, parseViewKey } from "../../../src/systems/thread/model/view-descriptor.ts";
import { hostAllows, pageHost, threadHost } from "../../../src/systems/thread/model/viewer-host.ts";
import { clearVizChoice } from "../../../src/systems/thread/model/viz-flow.ts";
import { clampViewerWidth } from "../../../src/systems/thread/model/viewer-width.ts";
import { vizKey } from "../../../src/shared/chat-bar/viz-mode.ts";

describe("viewer model", () => {
	it("a frame descriptor always uses the thread's wolf and rejects other kinds, a missing path and non-objects", () => {
		assert.deepEqual(parseFrameDescriptor({ kind: "frame", path: "a.html", wolf: "evil", rev: 3, title: "T" }, "mine"), { kind: "frame", id: "a.html", wolf: "mine", title: "T", rev: 3 });
		assert.equal(parseFrameDescriptor({ kind: "work", id: "x" }, "mine"), null);
		assert.equal(parseFrameDescriptor({ kind: "frame" }, "mine"), null);
		assert.equal(parseFrameDescriptor("frame", "mine"), null);
	});
	it("view keys split at the first colon", () => {
		assert.deepEqual(parseViewKey("kb:a:b"), { kind: "kb", id: "a:b" });
		assert.equal(parseViewKey("kb:"), null);
	});
	it("the width clamps between 320px and 70% of the window", () => {
		assert.equal(clampViewerWidth(100, 1000), 320);
		assert.equal(clampViewerWidth(900, 1000), 700);
		assert.equal(clampViewerWidth(500, 1000), 500);
	});
	it("viz keys drop the wolf prefix when the thread id has it", () => {
		assert.equal(vizKey("w", "w/t1"), "wolfpack:viz:w/t1");
	});
	it("the viz choice clears only when the viewer goes from open to closed, not on a reload that starts closed", () => {
		assert.equal(clearVizChoice(true, false, true), true);
		assert.equal(clearVizChoice(false, false, true), false);
		assert.equal(clearVizChoice(false, true, true), false);
		assert.equal(clearVizChoice(true, false, false), false);
	});
	it("a thread host allows every kind and a page host only its own", () => {
		assert.equal(hostAllows(threadHost("w", "w/t"), "frame"), true);
		assert.equal(hostAllows(pageHost("settings:w", ["prompt"]), "work"), false);
	});
});
