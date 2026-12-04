/** Seam: viewerLinkTarget decides whether a click on a link opens the viewer (SH-11.7, SH-11.15, TH-22.4). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { viewerLinkTarget } = await import("../../../src/systems/thread/model/viewer-links.ts");
const { threadHost, pageHost } = await import("../../../src/systems/thread/model/viewer-host.ts");

const click = (o: Partial<{ button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean }> = {}) => ({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false, ...o });
const host = threadHost("howler", "f1");

describe("viewerLinkTarget", () => {
	it("a plain left click on a KB entry or work link opens that kind in the viewer", () => {
		assert.deepEqual(viewerLinkTarget("#/kb/entry?id=kb-wolfpack-AbC1234", click(), host), { kind: "kb", id: "kb-wolfpack-AbC1234" });
		assert.deepEqual(viewerLinkTarget("#/work?id=work-wolfpack-AbC1234", click(), host), { kind: "work", id: "work-wolfpack-AbC1234" });
	});
	it("a modified click, a non-left button or a prevented event keeps the real href", () => {
		for (const o of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) {
			assert.equal(viewerLinkTarget("#/work?id=work-wolfpack-AbC1234", click(o), host), null);
		}
	});
	it("other links, and kinds the host does not allow, are left alone", () => {
		assert.equal(viewerLinkTarget("https://example.com/x", click(), host), null);
		assert.equal(viewerLinkTarget("#/settings", click(), host), null);
		assert.equal(viewerLinkTarget("#/kb/entry?id=k1", click(), pageHost("settings", ["prompt"])), null);
	});
});
