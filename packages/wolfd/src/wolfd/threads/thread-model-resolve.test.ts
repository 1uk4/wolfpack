import { describe, expect, it } from "vitest";
import { effectiveThreadModel, providerRegistered, providersInUse, tierProviderMap } from "./thread-model-resolve.js";

const tier = { provider: "claude-stateless", modelId: "claude-opus-4-7", thinking: "high" };
const registered = (p: string) => p === "anthropic" || p === "acme";

describe("effectiveThreadModel", () => {
  it("runs a stored model on its own provider when the wolf has that provider registered", () => {
    expect(effectiveThreadModel({ stored: { provider: "acme", id: "m1" }, tier, registered })).toEqual({
      model: { provider: "acme", modelId: "m1" },
      thinkingLevel: "high",
      fallback: false,
    });
  });
  it("keeps the same model id distinct per provider on a non-legacy tier", () => {
    const r = effectiveThreadModel({ stored: { provider: "anthropic", id: "m" }, tier: { provider: "acme", modelId: "x" }, registered });
    expect(r.model).toEqual({ provider: "anthropic", modelId: "m" });
  });
  it("still resolves an old stored pick under the wolf's own engine provider id (migration)", () => {
    const r = effectiveThreadModel({ stored: { provider: "claude-stateless", id: "claude-fable-5" }, tier, registered: () => false });
    expect(r).toEqual({ model: { provider: "claude-stateless", modelId: "claude-fable-5" }, thinkingLevel: "high", fallback: false });
  });
  it("LEGACY: a stored anthropic pick on a subscription tier without an API provider runs on the tier's provider", () => {
    const r = effectiveThreadModel({ stored: { provider: "anthropic", id: "claude-fable-5" }, tier, registered: () => false });
    expect(r).toEqual({ model: { provider: "claude-stateless", modelId: "claude-fable-5" }, thinkingLevel: "high", fallback: false });
  });
  it("uses the tier's model when nothing is stored", () => {
    expect(effectiveThreadModel({ stored: null, tier, registered })).toMatchObject({
      model: { provider: "claude-stateless", modelId: "claude-opus-4-7" },
      fallback: false,
    });
  });
  it("with the real registry check: a stored openai pick falls back, a loaded plug-in provider pick is honoured", () => {
    const registeredHere = providerRegistered(["claude-stateless"], [{ provider: "acme" }]);
    expect(effectiveThreadModel({ stored: { provider: "openai", id: "gpt-x" }, tier, registered: registeredHere }).fallback).toBe(true);
    expect(effectiveThreadModel({ stored: { provider: "acme", id: "m1" }, tier, registered: registeredHere })).toMatchObject({
      model: { provider: "acme", modelId: "m1" },
      fallback: false,
    });
  });
  it("boot and settings paths agree: one tier-provider map gives the same registered check", () => {
    const map = tierProviderMap((t) => ({ provider: t === "fast" ? "openai" : "anthropic" }));
    expect(map).toEqual({ main: "anthropic", smart: "anthropic", fast: "openai" });
    expect(providersInUse(map)).toEqual(["anthropic", "openai"]);
    expect(providerRegistered(providersInUse(map), [])("openai")).toBe(true);
    expect(providerRegistered(providersInUse(map), [])("gemini")).toBe(false);
  });
});
