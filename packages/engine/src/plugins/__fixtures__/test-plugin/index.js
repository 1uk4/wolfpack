import { createProvider } from "@earendil-works/pi-ai/models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

// Fixture plug-in for load.e2e tests: a fake main-tier provider and a fake engine adapter that answers with fixed data.
const fixtureStream = (model) => {
  const out = createAssistantMessageEventStream();
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const message = { role: "assistant", content: [{ type: "text", text: "hello from plugin" }], api: "fixture", provider: "fixture-main", model: model.id, usage: zero, stopReason: "stop", timestamp: 0 };
  queueMicrotask(() => {
    out.push({ type: "done", reason: "stop", message });
    out.end();
  });
  return out;
};

export default {
  apiVersion: 1,
  createProvider: () => ({
    provider: createProvider({
      id: "fixture-main",
      auth: { apiKey: { name: "fixture", check: async () => undefined, resolve: async () => ({ auth: { apiKey: "k" }, source: "fixture" }) } },
      models: [{ id: "m1", name: "M1", api: "fixture", provider: "fixture-main", baseUrl: "", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 }],
      api: { stream: fixtureStream, streamSimple: fixtureStream },
    }),
  }),
  createEngineAdapter: () => ({ extract: async () => ({ data: { answer: "from-plugin" }, usage: { inputTokens: 1, outputTokens: 1 } }) }),
  limitsProvider: { provider: "fixture-main", providerLabel: "Fixture" },
  limits: async () => [],
  warm: async () => {
    globalThis.__fixtureWarmed = (globalThis.__fixtureWarmed ?? 0) + 1;
  },
};
