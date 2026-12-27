import { describe, it, expect } from "vitest";
import { parseFrontmatter } from "@wolfpack/engine";
import { Entry } from "@wolfpack/kb-core/knowledge";
import { renderEntry } from "./commit.js";

const legacy = {
  id: "kb-wolfpack-abc1234",
  domain: "wolfpack",
  contentHash: "h",
  created: "2026-01-01",
  updated: "2026-01-01",
  title: "T title",
  kind: { type: "architecture" },
  summary: "S",
  detail: "D",
  confidence: "high",
  facets: {},
  relations: [],
  section: "sec-wolfpack-abc123",
  placement: { basis: "routed", fit: 0.8 },
  authority: "curated",
  maturity: "active",
  currency: "live",
  verified: false,
};

describe("renderEntry frontmatter shape", () => {
  it("writes workspace and status, mirrors domain for old readers, and never writes section", () => {
    const { fields } = parseFrontmatter(renderEntry(Entry.parse(legacy)));
    expect(fields.workspace).toBe("wolfpack");
    expect(fields.domain).toBe("wolfpack");
    expect(fields.status).toBe("live");
    expect("section" in fields).toBe(false);
  });
});
