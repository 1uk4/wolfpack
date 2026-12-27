import { describe, expect, it } from "vitest";
import { kbTargetsOfTool } from "./activity-kb.js";

describe("kbTargetsOfTool for the kb tools", () => {
  it("maps kb_read to the entry and kb_map/kb_search to the domain", () => {
    expect(kbTargetsOfTool("kb_read", { id: "kb-wolfpack-abc123" })).toEqual([{ kind: "kb-entry", id: "kb-wolfpack-abc123", domain: "wolfpack" }]);
    expect(kbTargetsOfTool("kb_map", { domain: "spot", section: "sec-spot-x" })).toEqual([{ kind: "domain", id: "spot", domain: "spot" }]);
    expect(kbTargetsOfTool("kb_search", { query: "deploy", domain: "spot" })).toEqual([{ kind: "domain", id: "spot", domain: "spot" }]);
    expect(kbTargetsOfTool("kb_search", { query: "deploy" })).toEqual([]);
  });
});

describe("kbTargetsOfTool kb_*", () => {
  it("trims the id like the tool and drops over-long or unsafe ids", () => {
    expect(kbTargetsOfTool("kb_read", { id: " kb-alpha-a1 " })).toEqual([{ kind: "kb-entry", id: "kb-alpha-a1", domain: "alpha" }]);
    expect(kbTargetsOfTool("kb_read", { id: "kb-alpha-" + "x".repeat(100) })).toEqual([]);
    expect(kbTargetsOfTool("kb_read", { id: "kb-alpha-../x" })).toEqual([]);
    expect(kbTargetsOfTool("kb_search", { query: "q" })).toEqual([]);
  });
});
