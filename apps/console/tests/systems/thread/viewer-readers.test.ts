/** Work and Knowledge register the viewer's reader views in the viewer.reader slot, keyed by a static readerKind (TH-22.13, TH-20.10). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const work = (await import("../../../src/systems/work/index.ts")).default;
const kb = (await import("../../../src/systems/knowledge/index.ts")).default;
const kindOf = (m: { slots: Record<string, unknown> }) => (m.slots["viewer.reader"] as { readerKind?: string } | undefined)?.readerKind;

describe("viewer readers", () => {
	it("Work reads kind work and Knowledge reads kind kb", () => {
		assert.equal(kindOf(work as never), "work");
		assert.equal(kindOf(kb as never), "kb");
	});
});
