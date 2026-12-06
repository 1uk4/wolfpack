import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeRenderSettings } from "../../../src/systems/graph/model/settings/schema.ts";

describe("sectionDepthStep setting", () => {
	it("defaults to 1.6 and clamps to 1..3, bad values take the default", () => {
		assert.equal(sanitizeRenderSettings({}).sectionDepthStep, 1.6);
		assert.equal(sanitizeRenderSettings({ sectionDepthStep: 0.2 }).sectionDepthStep, 1);
		assert.equal(sanitizeRenderSettings({ sectionDepthStep: 9 }).sectionDepthStep, 3);
		assert.equal(sanitizeRenderSettings({ sectionDepthStep: 2 }).sectionDepthStep, 2);
		assert.equal(sanitizeRenderSettings({ sectionDepthStep: "x" }).sectionDepthStep, 1.6);
	});
});
