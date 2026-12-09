import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { visiblePages, landingFor } = await import("../../src/systems/settings/model/index.ts");

describe("settings shell pages", () => {
	it("lists the groups in order and leaves out Usage when its system is off", () => {
		const on = visiblePages(new Set(["usage"])).map((p) => p.label);
		assert.deepEqual(on, ["Pack", "Wolves", "How it works", "Connections", "Workspaces & domains", "Usage", "Appearance", "Keyboard", "Pane widths", "Graph", "Default model"]);
		assert.equal(visiblePages(new Set()).some((p) => p.id === "usage"), false);
	});
	it("filters by the sidebar search, ignoring case", () => {
		assert.deepEqual(visiblePages(new Set(), "KEY").map((p) => p.id), ["keyboard"]);
	});
	it("sends old tab and section addresses to their new page", () => {
		assert.deepEqual(landingFor("updates", null), { page: "pack", sub: "updates" });
		assert.deepEqual(landingFor("workspace", null), { page: "workspaces" });
		assert.deepEqual(landingFor(null, "settings.models"), { page: "default-model" });
		assert.equal(landingFor(null, "memory.x"), null);
	});
});
