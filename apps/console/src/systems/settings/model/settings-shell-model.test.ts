import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { visiblePages, landingFor, dedupeExtras } = await import("./index.ts");

describe("settings shell pages", () => {
  it("lists the groups in order and leaves out Usage when its system is off", () => {
    const on = visiblePages(new Set(["usage"])).map((p) => p.label);
    assert.deepEqual(on, ["Pack", "Wolves", "Skills", "How it works", "Connections", "Workspaces & domains", "Usage", "Appearance", "Keyboard", "Pane widths"]);
    assert.equal(
      visiblePages(new Set()).some((p) => p.id === "usage"),
      false,
    );
  });
  it("filters by the sidebar search, ignoring case", () => {
    assert.deepEqual(
      visiblePages(new Set(), "KEY").map((p) => p.id),
      ["keyboard"],
    );
  });
  it("sends old tab and section addresses to their new page", () => {
    assert.deepEqual(landingFor("updates", null), { page: "pack", sub: "updates" });
    assert.deepEqual(landingFor("pack", "keys"), { page: "connections" });
    assert.deepEqual(landingFor("pack", "devices"), { page: "connections" });
    assert.deepEqual(landingFor("workspace", null), { page: "workspaces" });
    assert.equal(landingFor(null, "memory.x"), null);
  });
  it("drops a system section whose title repeats a built-in page", () => {
    const extras = [
      { title: "Keyboard", key: "x.keyboard" },
      { title: "Memory", key: "memory.x" },
    ];
    assert.deepEqual(
      dedupeExtras(extras).map((e) => e.key),
      ["memory.x"],
    );
  });
});
