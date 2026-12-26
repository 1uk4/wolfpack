/** Seam: buildGraphs (settings model). The prompt graphs as data: order of the system blocks, markers, empty per-request graph, unknown ids under Other. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildGraphs, dependencyEdges } from "./prompt-graphs.ts";

const row = (id: string, editable = false, label = id) => ({ id, group: "g", label, editable, text: "" });

describe("prompt graphs", () => {
  it("chains the system blocks in composition order, with the editable source feeding its block", () => {
    const g = buildGraphs([row("system.header"), row("system.identity"), row("identity", true), row("system.ending-turn")], null).find(
      (x) => x.key === "system",
    )!;
    assert.deepEqual(
      g.nodes.map((n) => n.id),
      ["system.header", "system.identity", "identity", "system.ending-turn"],
    );
    assert.ok(g.edges.some((e) => e.from === "identity" && e.to === "system.identity"));
    assert.ok(g.edges.some((e) => e.from === "system.identity" && e.to === "system.ending-turn"));
    assert.equal(g.nodes.find((n) => n.id === "identity")!.marker, "editable");
    assert.equal(g.nodes.find((n) => n.id === "system.header")!.marker, "read-only");
  });

  it("leaves the per-request graph empty when the wolf lists no request prompts", () => {
    const g = buildGraphs([row("system.header")], null).find((x) => x.key === "request")!;
    assert.equal(g.nodes.length, 0);
  });

  it("puts an unknown prompt under an Other node and marks the hub step missing without hub rows", () => {
    const gs = buildGraphs([row("pipeline.distill"), row("brand-new")], null);
    const sys = gs.find((x) => x.key === "system")!;
    assert.ok(sys.edges.some((e) => e.from === "other" && e.to === "brand-new"));
    assert.equal(gs.find((x) => x.key === "kb")!.nodes.find((n) => n.id === "hub-curation")!.hubMissing, true);
  });

  it("reverses feed edges into depends-on edges for the layout", () => {
    assert.deepEqual(dependencyEdges([{ from: "a", to: "b" }]), [{ from: "b", to: "a" }]);
  });
});
