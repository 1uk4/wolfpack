import { describe, it, expect } from "vitest";
import { insertEntry, type RebuildEntry, type RebuildState } from "./rebuild.js";
import type { Section } from "@wolfpack/kb-core/knowledge";

const V = [1, 0.1, 0, 0];
const sec = (id: string, parent: string | null, depth: number): Section =>
  ({
    id,
    domain: "wp",
    parent,
    depth,
    label: id,
    title: id,
    centroid: V,
    memberCount: 1,
    childIds: [],
    summary: "",
    summaryHash: "",
    dirty: false,
    memberCountAtLastLabel: 0,
    created: "x",
    updated: "x",
  }) as unknown as Section;

describe("rebuild insertEntry keeps the legacy placement stops", () => {
  it("a general entry (architecture) stops at depth 1 by its abstraction score, where the sweep would descend to the depth-2 leaf", async () => {
    const state: RebuildState = { sections: [sec("r", null, 0), sec("c1", "r", 1), sec("c2", "c1", 2)], assignment: new Map([["e0", "c2"]]) };
    const vec = new Map<string, number[]>([["e0", V]]);
    const entry: RebuildEntry = { id: "e1", title: "e1", vector: V, kind: "architecture" };
    const target = await insertEntry(state, entry, vec, "wp");
    expect(target).toBe("c1");
  });
});
