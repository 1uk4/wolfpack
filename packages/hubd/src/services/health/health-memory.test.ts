import { afterEach, describe, expect, it, vi } from "vitest";
import { createHubHealth } from "./health.js";

/** hubd's own inventory entry says how its curator reaches Claude, never the credential itself. */
describe("hubd self inventory entry: memoryTransport", () => {
  afterEach(() => vi.unstubAllEnvs());
  const selfEntry = (env: Record<string, string>) => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const h = createHubHealth();
    try {
      return h.self();
    } finally {
      h.stop();
    }
  };

  it("reports api for an API key, none for neither, and never the secret", () => {
    const keyed = selfEntry({ ANTHROPIC_API_KEY: "sk-ant-api-SECRET" });
    expect(keyed.memoryTransport).toBe("api");
    expect(JSON.stringify(keyed)).not.toContain("SECRET");
    expect(selfEntry({}).memoryTransport).toBe("none");
    expect(selfEntry({ HUBD_PLUGINS: "acme" }).memoryTransport).toBe("plugin");
    expect(selfEntry({ HUBD_PLUGINS: "acme", ANTHROPIC_API_KEY: "sk-x" }).memoryTransport).toBe("api");
  });
});
