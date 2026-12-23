import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildTaskGraph, isWorkEvent, isWorkItemId, type GraphChild, type GraphFeature } from "./task-graph.ts";

const child = (id: string, stage: string, dependsOn: string[] = [], archived = false): GraphChild => ({
  id,
  title: `T-${id}`,
  kind: "task",
  stage,
  dependsOn,
  ...(archived ? { archived: true } : {}),
});
const feature = (children: GraphChild[], o: Partial<GraphFeature> = {}): GraphFeature => ({ id: "F", title: "Feat", stage: "in_build", children, ...o });
const graph = (f: GraphFeature) => {
  const g = buildTaskGraph(f);
  assert.equal(g.kind, "graph");
  return g as Extract<typeof g, { kind: "graph" }>;
};
const statuses = (g: ReturnType<typeof graph>) => Object.fromEntries(g.nodes.map((n) => [n.id, n.status]));

describe("buildTaskGraph", () => {
  it("derives shipped / building / ready / blocked from stage and dependencies", () => {
    const g = graph(
      feature([
        child("a", "shipped"),
        child("l", "live"),
        child("b", "in_build", ["a"]),
        child("c", "approved", ["a", "l"]),
        child("d", "plan", ["b"]),
        child("e", "idea", ["a", "d"]),
        child("f", "idea"),
      ]),
    );
    assert.deepEqual(statuses(g), { a: "shipped", l: "shipped", b: "building", c: "ready", d: "blocked", e: "blocked", f: "ready" });
  });

  it("edges run dependency to dependent; a dependency outside the feature draws no edge and blocks", () => {
    const g = graph(feature([child("a", "shipped"), child("b", "idea", ["a"]), child("c", "idea", ["b", "a"]), child("d", "idea", ["OUTSIDE"])]));
    assert.deepEqual(g.edges, [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
      { from: "a", to: "c" },
    ]);
    assert.equal(statuses(g).d, "blocked");
  });

  it("counts shipped over visible nodes and adds 'ready to graduate' once the feature itself shipped", () => {
    assert.equal(graph(feature([child("a", "shipped"), child("b", "live"), child("c", "idea")])).label, "2/3 shipped");
    assert.equal(graph(feature([child("a", "shipped")], { stage: "shipped" })).label, "1/1 shipped · ready to graduate");
  });

  it("hides archived children unless the feature is archived; a dependency on one counts as done", () => {
    const kids = [child("a", "shipped", [], true), child("b", "idea", ["a"]), child("c", "shipped")];
    const hidden = graph(feature(kids));
    assert.deepEqual(
      hidden.nodes.map((n) => n.id),
      ["b", "c"],
    );
    assert.deepEqual(hidden.edges, []);
    assert.equal(statuses(hidden).b, "ready");
    const shown = graph(feature(kids, { archived: true }));
    assert.equal(statuses(shown).a, "archived");
    assert.equal(shown.edges.length, 1);
  });

  it("a container (the Inbox) is not graphed, only counted", () => {
    assert.deepEqual(buildTaskGraph(feature([child("a", "idea"), child("b", "idea")], { container: true })), {
      kind: "inbox",
      featureId: "F",
      title: "Feat",
      count: 2,
    });
  });
});

describe("work id and event helpers", () => {
  it("isWorkItemId takes the full id and nothing else", () => {
    assert.equal(isWorkItemId("work-wolfpack-PDyusY2"), true);
    assert.equal(isWorkItemId("PDyusY2"), false);
    assert.equal(isWorkItemId("work-wolfpack-short"), false);
  });

  it("isWorkEvent is a Record or observation about a work item", () => {
    assert.equal(isWorkEvent({ type: "record_written", target: { kind: "work" } }), true);
    assert.equal(isWorkEvent({ type: "observation_captured", target: { kind: "kb" } }), false);
    assert.equal(isWorkEvent({ type: "other", target: { kind: "work" } }), false);
  });
});
