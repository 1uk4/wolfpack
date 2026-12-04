/** Work, Knowledge and Settings register the viewer's reader views in the viewer.reader slot, keyed by static kinds (TH-22.13, TH-20.10). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readerKindsOf } from "../../../src/systems/thread/model/viewer-readers.ts";

const work = (await import("../../../src/systems/work/index.ts")).default;
const kb = (await import("../../../src/systems/knowledge/index.ts")).default;
const settings = (await import("../../../src/systems/settings/index.ts")).default;
const kindsOf = (m: { slots?: Record<string, unknown> }) => readerKindsOf(m.slots?.["viewer.reader"]);

describe("viewer readers", () => {
	it("Work reads work and graduation, Knowledge reads kb, Settings reads prompt", () => {
		assert.deepEqual(kindsOf(work as never), ["work", "graduation"]);
		assert.deepEqual(kindsOf(kb as never), ["kb"]);
		assert.deepEqual(kindsOf(settings as never), ["prompt"]);
	});
});
