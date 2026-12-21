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

describe("name lists", () => {
	it("drops names over 128 chars, falls back from empty domains to the legacy domain, and gives null when nothing is left", () => {
		const long = "x".repeat(129);
		assert.equal(sanitizeRenderSettings({ wolves: [long] }).wolves, null);
		assert.deepEqual(sanitizeRenderSettings({ wolves: [long, "alpha"] }).wolves, ["alpha"]);
		assert.deepEqual(sanitizeRenderSettings({ domains: [], domain: "alpha" }).domains, ["alpha"]);
		assert.equal(sanitizeRenderSettings({ domains: [], domain: null }).domains, null);
	});
});
