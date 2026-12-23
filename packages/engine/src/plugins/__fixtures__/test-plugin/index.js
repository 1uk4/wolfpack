// Fixture plug-in for load.e2e tests: a fake main-tier provider and a fake engine adapter that answers with fixed data.
export default {
  apiVersion: 1,
  createProvider: () => ({ provider: { id: "fixture-main" } }),
  createEngineAdapter: () => ({ extract: async () => ({ data: { answer: "from-plugin" }, usage: { inputTokens: 1, outputTokens: 1 } }) }),
  warm: async () => {
    globalThis.__fixtureWarmed = (globalThis.__fixtureWarmed ?? 0) + 1;
  },
};
