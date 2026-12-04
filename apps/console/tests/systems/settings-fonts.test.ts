import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { listFonts, fontFooter } = await import("../../src/systems/settings/model/fonts.ts");

describe("font list", () => {
	it("falls back to the ten curated families when the browser cannot list fonts, and explains why in the footer", async () => {
		const list = await listFonts({});
		assert.equal(list.source, "no-api");
		assert.equal(list.families.length, 10);
		assert.equal(list.families[0], "Arial");
		assert.equal(fontFooter("no-api"), "Common families — your installed list needs the desktop app");
		assert.equal(fontFooter("installed"), "Your installed fonts");
		assert.equal(fontFooter("unreadable"), "Common families — installed fonts could not be read");
	});
});
