/** Seam: systems/thread/model/feature-progress (TH-03.13-.18, .20): the bound feature's graph from Work API records, and the chip's two texts. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { featureGraphOf, progressParts } = await import("./feature-progress.ts");

const kid = (id: string, stage: string, dependsOn: string[] = []) => ({ id, title: `Task ${id}`, kind: "task", stage, dependsOn });
const feature = {
  id: "F",
  kind: "feature",
  title: "Feat",
  stage: "in_build",
  plan: "",
  record: "",
  children: [kid("a", "shipped"), kid("b", "in_build", ["a"]), kid("c", "plan", ["a"])],
};
const task = (id: string) => ({ id, kind: "task", title: `Task ${id}`, stage: "in_build", plan: "", record: "", partOf: "F" });

describe("feature progress model", () => {
  it("a bound task highlights its node and counts shipped children", () => {
    const m = featureGraphOf(task("b") as never, feature as never);
    assert.ok(m && m.boundId === "b");
    assert.equal(m.graph.nodes.length, 3);
    assert.equal(m.label, "1/3 done");
  });
  it("a thread bound to the feature itself highlights no node", () => {
    const m = featureGraphOf(feature as never, feature as never);
    assert.equal(m?.boundId, null);
  });
  it("no feature, nothing to show", () => {
    assert.equal(featureGraphOf({ id: "x", kind: "task", title: "T", stage: "plan", plan: "", record: "" } as never, null), null);
  });
  it("splits the title from the n/m progress", () => {
    const m = featureGraphOf(task("b") as never, feature as never)!;
    assert.deepEqual(progressParts(m), { title: "Feat", progress: "1/3 done" });
  });
});
