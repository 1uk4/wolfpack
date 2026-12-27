import { describe, expect, it } from "vitest";
import { PackGraphSchema } from "./schema.js";
import { buildGraph, type GraphInput } from "./build.js";

const input: GraphInput = {
  pack: "demo",
  at: 1000,
  machines: [
    { id: "m2", name: "Ranger Box" },
    { id: "m1", name: "Alpha Mac" },
  ],
  workspaces: [{ id: "acme", label: "Acme" }],
  wolves: [
    { name: "howler", machine: "m2", workspaces: ["acme"] },
    { name: "alpha", machine: "m1" },
  ],
  threads: [{ id: "t1", wolf: "alpha", workspace: "acme", task: "work-acme-A1" }],
  kbEntries: [
    { id: "e1", domain: "acme", title: "Pricing", state: "open", touchedBy: [{ wolf: "alpha", mode: "writes" }] },
    { id: "e2", domain: "acme", title: "Old", state: "idle" },
  ],
  workItems: [
    { id: "work-acme-A1", domain: "acme", title: "Ship", open: true, partOf: "work-acme-A0", dependsOn: [] },
    { id: "work-acme-A0", domain: "acme", title: "Feature", open: true, partOf: null, dependsOn: [] },
    { id: "work-acme-Z9", domain: "acme", title: "Done", open: false, partOf: null, dependsOn: [] },
  ],
  memory: { pending: 3, topics: [{ wolf: "alpha", name: "notes", entries: 4 }] },
};

describe("buildGraph", () => {
  it("builds literal nodes and edges, sorted, only open or touched things, no live fields", () => {
    const g = buildGraph(input);
    expect(g).toEqual({
      v: 1,
      pack: "demo",
      at: 1000,
      nodes: [
        { id: "den:alpha:notes", kind: "den-topic", label: "notes", counts: { entries: 4 } },
        { id: "dom:acme", kind: "kb-domain", label: "acme", counts: { entries: 1 } },
        { id: "ent:e1", kind: "kb-entry", label: "Pricing", workspace: "acme" },
        { id: "hub", kind: "hub", label: "hub" },
        { id: "mach:m1", kind: "machine", label: "Alpha Mac" },
        { id: "mach:m2", kind: "machine", label: "Ranger Box" },
        { id: "memory-pipeline", kind: "memory-pipeline", label: "memory", counts: { pending: 3 } },
        { id: "thr:t1", kind: "thread", label: "t1", workspace: "acme" },
        { id: "wolf:alpha", kind: "wolf", label: "alpha" },
        { id: "wolf:howler", kind: "wolf", label: "howler" },
        { id: "work:work-acme-A0", kind: "work-item", label: "Feature", workspace: "acme" },
        { id: "work:work-acme-A1", kind: "work-item", label: "Ship", workspace: "acme" },
        { id: "ws:acme", kind: "workspace", label: "Acme", counts: { workItems: 2, threads: 1, kbEntries: 1 } },
      ],
      edges: [
        { from: "den:alpha:notes", to: "wolf:alpha", kind: "in" },
        { from: "ent:e1", to: "dom:acme", kind: "in" },
        { from: "hub", to: "mach:m1", kind: "hosts" },
        { from: "hub", to: "mach:m2", kind: "hosts" },
        { from: "mach:m1", to: "wolf:alpha", kind: "hosts" },
        { from: "mach:m2", to: "wolf:howler", kind: "hosts" },
        { from: "thr:t1", to: "work:work-acme-A1", kind: "bound-to" },
        { from: "thr:t1", to: "ws:acme", kind: "in" },
        { from: "wolf:alpha", to: "ent:e1", kind: "writes" },
        { from: "wolf:alpha", to: "thr:t1", kind: "runs" },
        { from: "wolf:howler", to: "ws:acme", kind: "in" },
        { from: "work:work-acme-A0", to: "ws:acme", kind: "in" },
        { from: "work:work-acme-A1", to: "work:work-acme-A0", kind: "child-of" },
        { from: "work:work-acme-A1", to: "ws:acme", kind: "in" },
      ],
    });
    expect(JSON.stringify(g)).not.toMatch(/status|waiting|running/);
  });

  it("draws no work-item edge to a workspace that has no ws node", () => {
    const g = buildGraph({ ...input, workspaces: [] });
    expect(g.edges.filter((e) => e.from.startsWith("work:") && e.kind === "in")).toEqual([]);
  });

  it("is deterministic regardless of input order", () => {
    const rev: GraphInput = {
      ...input,
      machines: [...input.machines].reverse(),
      wolves: [...input.wolves].reverse(),
      kbEntries: [...input.kbEntries].reverse(),
    };
    expect(buildGraph(rev)).toEqual(buildGraph(input));
  });

  it("works without work items or memory state", () => {
    const g = buildGraph({ pack: "demo", at: 1, machines: [], workspaces: [], wolves: [], threads: [], kbEntries: [] });
    expect(g.nodes).toEqual([{ id: "hub", kind: "hub", label: "hub" }]);
    expect(g.edges).toEqual([]);
  });

  it("clamps a long title so the graph still passes the wire schema (a 188-char work title hid every wolf on the map)", () => {
    const long = "T".repeat(188);
    const g = buildGraph({ ...input, workItems: [{ id: "work-acme-A1", domain: "acme", title: long, open: true, partOf: null, dependsOn: [] }] });
    expect(PackGraphSchema.safeParse(g).success).toBe(true);
    expect(g.nodes.find((n) => n.id === "work:work-acme-A1")?.label).toBe("T".repeat(119) + "…");
  });

  it("marks a git workspace node with counts.git and leaves a folder workspace unmarked", () => {
    const g = buildGraph({ ...input, workspaces: [{ id: "acme", git: true }, { id: "notes" }] });
    expect(g.nodes.find((n) => n.id === "ws:acme")?.counts?.git).toBe(1);
    expect(g.nodes.find((n) => n.id === "ws:notes")?.counts?.git).toBeUndefined();
    expect(g.nodes.find((n) => n.id === "ws:notes")?.counts?.folder).toBeUndefined();
  });

  it("marks only an explicit folder workspace with counts.folder", () => {
    const g = buildGraph({ ...input, workspaces: [{ id: "acme", git: true }, { id: "notes", folder: true }, { id: "bare" }] });
    expect(g.nodes.find((n) => n.id === "ws:notes")?.counts?.folder).toBe(1);
    expect(g.nodes.find((n) => n.id === "ws:acme")?.counts?.folder).toBeUndefined();
    expect(g.nodes.find((n) => n.id === "ws:bare")?.counts?.folder).toBeUndefined();
  });
});
