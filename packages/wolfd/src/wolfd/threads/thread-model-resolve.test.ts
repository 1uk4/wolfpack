import { describe, expect, it } from "vitest";
import { effectiveThreadModel } from "./thread-model-resolve.js";

const tier = { provider: "claude-stateless", modelId: "claude-opus-4-7", thinking: "high" };

describe("effectiveThreadModel", () => {
  it("runs a stored model of the same provider family on the wolf's own provider", () => {
    const r = effectiveThreadModel({ stored: { provider: "anthropic", id: "claude-fable-5" }, tier });
    expect(r).toEqual({ model: { provider: "claude-stateless", modelId: "claude-fable-5" }, thinkingLevel: "high", fallback: false });
  });
  it("uses the tier's model when nothing is stored", () => {
    expect(effectiveThreadModel({ stored: null, tier })).toEqual({
      model: { provider: "claude-stateless", modelId: "claude-opus-4-7" },
      thinkingLevel: "high",
      fallback: false,
    });
  });
  it("falls back to the tier's model, flagged, when the stored provider is not the wolf's", () => {
    const r = effectiveThreadModel({ stored: { provider: "openai", id: "gpt-x" }, tier });
    expect(r).toMatchObject({ model: { provider: "claude-stateless", modelId: "claude-opus-4-7" }, fallback: true });
  });
});
