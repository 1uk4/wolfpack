import { describe, expect, it } from "vitest";
import { parseSystemMap } from "./system-map.js";

const map = () => ({
  id: "sample", title: "Sample", summary: "s",
  trigger: { kind: "schedule", description: "every 12h or 40k tokens" },
  actors: [{ id: "w", kind: "wolf", label: "Wolf" }],
  modelCalls: [{ id: "m", label: "Consolidate", step: "consolidate", tier: "smart", promptIds: ["p1"], codeRef: "a.ts:3" }],
  codeSteps: [{ id: "c", label: "Collect", codeRef: "b.ts" }],
  stores: [{ id: "d", kind: "den", label: "Den" }],
  edges: [{ from: "w", to: "c", label: "triggers", crosses: "nothing" }, { from: "c", to: "m", label: "sends", crosses: "topics" }, { from: "m", to: "d", label: "writes", crosses: "topic files" }],
  verifiedAgainst: "abc123",
});

describe("system map", () => {
  it("accepts a complete map", () => {
    expect(parseSystemMap(map()).edges).toHaveLength(3);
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
});
