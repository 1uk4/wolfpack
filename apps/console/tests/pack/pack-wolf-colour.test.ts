import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { colourPatch, colourSwatches } from "../../src/systems/pack/model/wolf-colour.ts";
import { friendlyLoadError } from "../../src/shared/friendly-error.ts";

describe("wolf colour picker", () => {
	it("offers the theme palette with hex values and saves a pick without dropping the rest of the persona", () => {
		const sw = colourSwatches();
		assert.equal(sw.find((s) => s.key === "red")?.hex, "#f07178");
		assert.deepEqual(colourPatch({ identity: "Ada", color: "red" }, "blue"), { persona: { identity: "Ada", color: "blue" } });
	});
});
describe("friendly load error", () => {
	it("never shows route text", () => {
		const t = friendlyLoadError(new Error("GET /v1/wolves/ada/settings 404 not_found"), "the wolf settings");
		assert.equal(t.includes("/v1/"), false);
		assert.match(t, /wolf settings/);
	});
});
