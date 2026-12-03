import { describe, expect, it } from "vitest";
import type { PackGraph } from "@wolfpack/protocol";
import { applyDelta } from "./delta.js";

const g: PackGraph = {
  v: 1,
  pack: "demo",
  at: 1,
  nodes: [
    { id: "mach:m1", kind: "machine", label: "Alpha Mac" },
    { id: "thr:t1", kind: "thread", label: "t1" },
  ],
  edges: [],
};

describe("applyDelta", () => {
  it("patches a thread node's live fields without touching the input", () => {
    const r = applyDelta(g, { op: "patch", id: "thr:t1", status: "active", counts: { waiting: 2 } });
    expect(r.refetch).toBe(false);
    expect(r.graph.nodes[1]).toEqual({ id: "thr:t1", kind: "thread", label: "t1", status: "active", counts: { waiting: 2 } });
    expect(g.nodes[1]).toEqual({ id: "thr:t1", kind: "thread", label: "t1" });
  });

  it("upserts a new node and keeps nodes sorted", () => {
    const r = applyDelta(g, { op: "upsert", node: { id: "ent:e1", kind: "kb-entry", label: "Pricing" } });
    expect(r.graph.nodes.map((n) => n.id)).toEqual(["ent:e1", "mach:m1", "thr:t1"]);
  });

  it("removes a node and its edges", () => {
    const withEdge: PackGraph = { ...g, edges: [{ from: "mach:m1", to: "thr:t1", kind: "hosts" }] };
    const r = applyDelta(withEdge, { op: "remove", id: "thr:t1" });
    expect(r.graph.nodes.map((n) => n.id)).toEqual(["mach:m1"]);
    expect(r.graph.edges).toEqual([]);
  });

  it("is a no-op asking for a refetch for a refetch-only kind", () => {
    const r = applyDelta(g, { op: "patch", id: "mach:m1", status: "offline" });
    expect(r).toEqual({ graph: g, refetch: true });
    const u = applyDelta(g, { op: "upsert", node: { id: "ws:acme", kind: "workspace", label: "Acme" } });
    expect(u).toEqual({ graph: g, refetch: true });
  });

  it("asks for a refetch on a graph.changed event, leaving the graph as is", () => {
    expect(applyDelta(g, { op: "changed", kinds: ["kb-entry"] })).toEqual({ graph: g, refetch: true });
  });
});
