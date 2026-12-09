import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { visiblePages, landingFor, dedupeExtras, wolfMarkColor } = await import("../../src/systems/settings/model/index.ts");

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
	it("drops a system section whose title repeats a built-in page", () => {
		const extras = [{ title: "Graph", key: "graph.render" }, { title: "Memory", key: "memory.x" }];
		assert.deepEqual(dedupeExtras(extras).map((e) => e.key), ["memory.x"]);
	});
	it("gives a wolf the colour the chat bar shows: its configured colour, else the automatic one", () => {
		assert.equal(wolfMarkColor("hal", "blue"), "blue");
		assert.equal(wolfMarkColor("hal", "blue") === wolfMarkColor("jack", "green"), false);
		assert.equal(wolfMarkColor("jack", undefined), wolfMarkColor("jack", ""));
	});
});
