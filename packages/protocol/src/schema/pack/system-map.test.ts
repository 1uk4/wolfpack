import { describe, expect, it } from "vitest";
import { HUB_PROMPT_IDS } from "../hub/hub-settings.js";
import { parseSystemMap } from "./system-map.js";

const map = () => ({
  id: "sample",
  title: "Sample",
  summary: "s",
  triggers: [{ id: "t", kind: "schedule", label: "Every 12h", description: "per wolf.yaml" }],
  actors: [{ id: "w", kind: "wolf", label: "Wolf" }],
  modelCalls: [{ id: "m", label: "Consolidate", step: "consolidate", tier: "smart", promptIds: ["p1"], codeRef: "a.ts:3" }],
  codeSteps: [{ id: "c", label: "Collect", codeRef: "b.ts" }],
  stores: [{ id: "d", kind: "den", label: "Den" }],
  edges: [
    { from: "t", to: "w", label: "triggers", crosses: "tick" },
    { from: "w", to: "c", label: "triggers", crosses: "nothing" },
    { from: "c", to: "m", label: "sends", crosses: "topics" },
    { from: "m", to: "d", label: "writes", crosses: "topic files" },
  ],
  verifiedAgainst: "abc123",
});

describe("system map", () => {
  it("core maps carry no code identifiers in their text", async () => {
    const { CORE_SYSTEM_MAPS } = await import("./maps/index.js");
    const bad = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\b[a-z]{2,}[A-Z][A-Za-z]*\b|<id>|system\.|\b(GET|POST|PUT|DELETE)\b|(^|\s)\/[a-z]/;
    for (const m of CORE_SYSTEM_MAPS) {
      const texts = [
        m.title,
        m.summary,
        ...[...m.triggers, ...m.actors, ...m.modelCalls, ...m.codeSteps, ...m.stores].flatMap((n) => [n.label, "description" in n ? n.description : ""]),
        ...m.edges.flatMap((e) => [e.crosses, e.when ?? ""]),
      ];
      for (const t of texts) expect(t, m.id).not.toMatch(bad);
    }
  });
  it("accepts a complete map", () => {
    expect(parseSystemMap(map()).edges).toHaveLength(4);
  });
  it("accepts choices on an actor and still parses a node without them", () => {
    const m = map() as any;
    m.actors[0].choices = [
      { id: "a", label: "A", tier: "fast", promptIds: ["agent.a"], role: "r", pane: true, tools: ["read"] },
      { id: "b", label: "B" },
    ];
    expect(parseSystemMap(m).actors[0]!.choices).toHaveLength(2);
    expect(parseSystemMap(map()).actors[0]!.choices).toBeUndefined();
    m.actors[0].choices = [{ id: "a" }];
    expect(() => parseSystemMap(m)).toThrow();
  });
  it("rejects an edge to an unknown node id", () => {
    const m = map();
    m.edges.push({ from: "m", to: "ghost", label: "returns", crosses: "x" });
    expect(() => parseSystemMap(m)).toThrow(/ghost/);
  });
  it("rejects an unknown store kind", () => {
    const m = map() as any;
    m.stores[0].kind = "cache";
    expect(() => parseSystemMap(m)).toThrow();
  });
  it("rejects a trigger id that is also a node id", () => {
    const m = map();
    m.triggers[0]!.id = "w";
    expect(() => parseSystemMap(m)).toThrow(/duplicate node id/);
  });
  it("rejects a map with no trigger and a negative row", () => {
    const none = map() as any;
    none.triggers = [];
    expect(() => parseSystemMap(none)).toThrow();
    const neg = map() as any;
    neg.actors[0].row = -1;
    expect(() => parseSystemMap(neg)).toThrow();
  });
  it("keeps the row hint on a node", () => {
    const m = map() as any;
    m.stores[0].row = 2;
    expect(parseSystemMap(m).stores[0]!.row).toBe(2);
  });
  it("cites only ids the hub serves for hub-sourced model calls, and the kb-curator is hub-sourced", async () => {
    const { CORE_SYSTEM_MAPS } = await import("./maps/index.js");
    const hubCalls = CORE_SYSTEM_MAPS.flatMap((m) => m.modelCalls).filter((c) => c.promptSource === "hub");
    expect(hubCalls).toHaveLength(7);
    for (const c of hubCalls) for (const id of c.promptIds) expect(HUB_PROMPT_IDS as readonly string[], c.id).toContain(id);
  });
});
