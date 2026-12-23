import { describe, expect, it } from "vitest";
import { LEGACY_RESERVED_PROVIDER_IDS, legacyCatalogProvider, legacyPickRunsOnTier } from "./legacy-provider.js";

describe("legacy provider fold", () => {
  it("folds every old subscription provider id (wolfd and console sets merged) onto anthropic", () => {
    for (const p of ["claude-stateless", "claude-agent-sdk", "pi-claude-bridge", "claude-bridge"]) {
      expect(legacyCatalogProvider(p)).toBe("anthropic");
      expect(legacyPickRunsOnTier("anthropic", p)).toBe(true);
    }
    expect(legacyCatalogProvider("acme")).toBe("acme");
    expect(legacyPickRunsOnTier("anthropic", "acme")).toBe(false);
    expect(legacyPickRunsOnTier("openai", "claude-stateless")).toBe(false);
  });
  it("reserves all four legacy ids", () => {
    expect([...LEGACY_RESERVED_PROVIDER_IDS].sort()).toEqual(["claude-agent-sdk", "claude-bridge", "claude-stateless", "pi-claude-bridge"]);
  });
});
