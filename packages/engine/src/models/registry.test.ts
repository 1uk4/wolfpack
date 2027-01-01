/** buildWolfModels: transport -> engine model registry. No SDK calls (provider factory is mocked). */
import { afterAll, describe, expect, it, vi } from "vitest";
import { createProvider } from "@earendil-works/pi-ai/models";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { join } from "node:path";
import { resolveModelTable, tierPiProvider } from "./tiers.js";
import { resolveWolfModel } from "../config/wolfconfig/tiers.js";
import { LOOKUP_MODELS, PROVIDER_FACTORIES } from "../providers/index.js";
import { buildModelRegistry, buildWolfModels, providersInUse, storedProviderIds } from "./registry.js";

const fakeProvider = () => {
  const base = createProvider({
    id: "fixture-plugin",
    auth: { check: async () => "test" } as any,
    models: [],
    api: {
      stream: () => {
        throw new Error("unused");
      },
      streamSimple: () => {
        throw new Error("unused");
      },
    },
  } as any);
  return Object.assign(base, { shutdown: vi.fn(), release: vi.fn(() => 0), liveQueries: 0 }) as any;
};

const tier = (provider: string, model = "m") => ({
  model,
  provider,
  piModel: `${provider}/${model}`,
  piProvider: provider,
});
const table = (main: string, smart = main, fast = main, transport: "api" | "plugin" = "api") =>
  ({ transport, tiers: { main: tier(main), smart: tier(smart), fast: tier(fast) } }) as never;
/** A plug-in-style provider registered next to the built-ins: `createProvider` stands in for the plug-in's own. */
const withPlugin = (createProvider: (o: any) => any) => ({
  ...PROVIDER_FACTORIES,
  "fixture-plugin": (ctx: any) => {
    const p = createProvider({ id: "fixture-plugin", env: ctx.env });
    return p?.provider ? p : { provider: p, forget: (id: string) => void p.release(id), dispose: () => p.shutdown() };
  },
});

const DEN_ROOT = mkdtempSync(join(tmpdir(), "models-test-"));
afterAll(() => rmSync(DEN_ROOT, { recursive: true, force: true }));

describe("anthropic models with an API key", () => {
  it("resolves Opus 5.6 and Sonnet 5.6, which pi-ai lacks, and leaves pi-ai's own models unchanged", () => {
    const serving = createModels();
    serving.setProvider(PROVIDER_FACTORIES.anthropic!({ cwd: "/w", env: {} }).provider);
    expect(serving.getModel("anthropic", "claude-opus-5-6")).toMatchObject({
      id: "claude-opus-5-6",
      name: "Claude Opus 5.6",
      contextWindow: 1_000_000,
      cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    });
    expect(serving.getModel("anthropic", "claude-sonnet-5-6")).toMatchObject({
      id: "claude-sonnet-5-6",
      name: "Claude Sonnet 5.6",
      contextWindow: 1_000_000,
      cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    });
    const piAi = createModels();
    piAi.setProvider(anthropicProvider());
    expect(serving.getModel("anthropic", "claude-opus-5-5")).toEqual(piAi.getModel("anthropic", "claude-opus-5-5"));
    expect(LOOKUP_MODELS.anthropic!({ cwd: "/w", env: {} }).map((m) => m.id)).toContain("claude-sonnet-5-6");
  });
});

describe("buildWolfModels", () => {
  it("anthropic-only tiers: no custom registry (engine default), plug-in provider never created", () => {
    const create = vi.fn();
    const m = buildWolfModels(table("anthropic"), { cwd: "/w", factories: withPlugin(create) });
    expect(m.models).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
    expect(() => {
      m.forget("s");
      m.dispose();
    }).not.toThrow();
  });

  it("a stray ANTHROPIC_BASE_URL (Claude Code sets it) does not leave the anthropic-only shortcut; only WOLFPACK_ANTHROPIC_BASE_URL does", () => {
    const stray = buildWolfModels(table("anthropic"), { cwd: "/w", env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:1" } });
    expect(stray.models).toBeUndefined();
    const own = buildWolfModels(table("anthropic"), { cwd: "/w", env: { WOLFPACK_ANTHROPIC_BASE_URL: "http://127.0.0.1:1" } });
    expect(own.models).toBeDefined();
    own.dispose();
  });

  it("plugin-only tiers: registry holds fixture-plugin only; dispose and forget reach its entry", () => {
    const provider = fakeProvider();
    const create = vi.fn(() => provider);
    const m = buildWolfModels(table("fixture-plugin", "fixture-plugin", "fixture-plugin", "plugin"), {
      cwd: "/w",
      env: { PATH: "/bin" },
      factories: withPlugin(create),
    });
    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ id: "fixture-plugin", env: { PATH: "/bin" } }));
    expect(m.models!.getProvider("fixture-plugin")).toBe(provider);
    expect(m.models!.getProvider("anthropic")).toBeUndefined();
    m.forget("sess-1");
    expect(provider.release).toHaveBeenCalledWith("sess-1");
    m.dispose();
    expect(provider.shutdown).toHaveBeenCalledOnce();
  });

  it("mixed providers per tier: one registry with both, built once each", () => {
    const provider = fakeProvider();
    const create = vi.fn(() => provider);
    const t = table("fixture-plugin", "fixture-plugin", "anthropic");
    expect(providersInUse(t)).toEqual(["fixture-plugin", "anthropic"]);
    const m = buildWolfModels(t, { cwd: "/w", factories: withPlugin(create) });
    expect(create).toHaveBeenCalledOnce();
    expect(m.models!.getProvider("fixture-plugin")).toBe(provider);
    expect(m.models!.getProvider("anthropic")?.id).toBe("anthropic");
    m.forget("x"); // anthropic has no forget: a no-op for it, still reaches the plug-in
    expect(provider.release).toHaveBeenCalledWith("x");
  });

  it("a tier config with no plug-in provider never loads it, even with one registered", () => {
    const create = vi.fn();
    const m = buildWolfModels(table("anthropic", "anthropic", "openrouter"), {
      cwd: "/w",
      factories: {
        ...withPlugin(create),
        anthropic: () => ({ provider: fakeProvider() as never }),
        openrouter: () => ({ provider: Object.assign(fakeProvider(), { id: "openrouter" }) as never }),
      },
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("an unknown provider is refused naming the map; already-built providers are disposed", () => {
    const dispose = vi.fn();
    expect(() =>
      buildWolfModels(table("anthropic", "nope"), { cwd: "/w", factories: { anthropic: () => ({ provider: fakeProvider() as never, dispose }) } }),
    ).toThrow(/no model provider "nope"/);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("legacy tables (transport only, no piProvider) resolve per transport", () => {
    const legacy = (transport: "api" | "plugin", prefix?: string) =>
      ({
        transport,
        tiers: {
          main: { model: "m", piModel: prefix ? `${prefix}/m` : undefined },
          smart: { model: "m", piModel: prefix ? `${prefix}/m` : undefined },
          fast: { model: "m", piModel: prefix ? `${prefix}/m` : undefined },
        },
      }) as never;
    expect(providersInUse(legacy("plugin", "openrouter"))).toEqual(["openrouter"]);
    expect(providersInUse(legacy("api", "anthropic"))).toEqual(["anthropic"]);
    expect(providersInUse(legacy("plugin"))).toEqual(["anthropic"]); // no piModel at all: the transport decides
    expect(providersInUse(legacy("api"))).toEqual(["anthropic"]);
  });
});

describe("resolveModelTable / resolveWolfModel: per-tier providers and legacy transport", () => {
  const pack = (extra: object = {}) =>
    ({
      main: { model: "claude-opus-5-5" },
      smart: { model: "claude-sonnet-5-5" },
      fast: { model: "claude-haiku-5-5" },
      transport: { local: "api", vps: "api" },
      ...extra,
    }) as never;
  const cfg = { capability: {} } as never;

  it("a tier's provider wins over the default; others keep anthropic", () => {
    const t = resolveModelTable({ pack: pack({ main: { model: "claude-opus-5-5", provider: "fixture-plugin" } }), location: "local" });
    expect(t.tiers.main.piModel).toBe("fixture-plugin/claude-opus-5-5");
    expect(t.tiers.fast.piModel).toBe("anthropic/claude-haiku-5-5");
    expect(providersInUse(t)).toEqual(["fixture-plugin", "anthropic"]);
    expect(resolveWolfModel(cfg, "main", t).provider).toBe("fixture-plugin");
    expect(resolveWolfModel(cfg, "fast", t).provider).toBe("anthropic");
  });

  it("a table file written before per-tier providers (no piProvider) still resolves", () => {
    const old = {
      location: "local",
      transport: "plugin",
      transportSource: "pack",
      warnings: [],
      steps: {},
      tiers: {
        main: { model: "claude-opus-5-5", provider: "fixture-plugin", piModel: "fixture-plugin/claude-opus-5-5" },
        smart: { model: "s", provider: "fixture-plugin", piModel: "fixture-plugin/s" },
        fast: { model: "f", provider: "fixture-plugin", piModel: "fixture-plugin/f" },
      },
    } as never;
    expect(resolveWolfModel(cfg, "main", old)).toMatchObject({ provider: "fixture-plugin", piModel: "fixture-plugin/claude-opus-5-5" });
  });
});

describe("registry lifecycle", () => {
  it("dispose is idempotent", () => {
    const provider = fakeProvider();
    const m = buildWolfModels(table("fixture-plugin"), { cwd: "/w", factories: withPlugin(() => provider) });
    m.dispose();
    m.dispose();
    expect(provider.shutdown).toHaveBeenCalledOnce();
  });
});

describe("stored provider ids resolve lookup-only", () => {
  const entry = (id: string) => (model: string) => ({
    id: model,
    name: model,
    api: id,
    provider: id,
    baseUrl: id,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1,
    maxTokens: 1,
  });
  const lookups = { anthropic: () => [entry("anthropic")("m")], "fixture-plugin": () => [entry("fixture-plugin")("m")] } as never;

  it("a stored anthropic ref on a plugin-only tier resolves, and the stub refuses to serve", async () => {
    const m = buildWolfModels(table("fixture-plugin"), { cwd: "/w", factories: withPlugin(() => fakeProvider()), storedProviders: ["anthropic"], lookups });
    const events: any[] = [];
    for await (const e of (m.models as any).streamSimple(m.models!.getModel("anthropic", "m"), { messages: [] })) events.push(e);
    expect(events[0].error.errorMessage).toMatch(/provider anthropic is not configured for this wolf/);
  });

  it("an in-use provider is never replaced by a stub; unknown stored ids are ignored; no stored extras keeps the default", () => {
    const provider = fakeProvider();
    const r = buildModelRegistry(["fixture-plugin"], {
      cwd: "/w",
      factories: withPlugin(() => provider),
      storedProviders: ["fixture-plugin", "mystery"],
      lookups,
    });
    expect(r.models.getProvider("fixture-plugin")).toBe(provider);
    expect(r.models.getProvider("mystery")).toBeUndefined();
    expect(buildWolfModels(table("anthropic"), { cwd: "/w", storedProviders: ["anthropic"] }).models).toBeUndefined();
  });

  it("storedProviderIds reads the provider ids a real den holds", async () => {
    const dir = mkdtempSync(join(tmpdir(), "den-"));
    try {
      const file = join(dir, "session.sqlite");
      expect(storedProviderIds(file)).toEqual([]);
      const reg = createModels();
      reg.setProvider(anthropicProvider());
      const h = await Harness.open(
        await openNodeSqliteStorage(file),
        { models: reg, registry: createRegistry(), env: () => new NodeExecutionEnv({ cwd: dir }) } as never,
        BACKGROUND_CONTEXT,
      );
      await h.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "anthropic", modelId: "claude-sonnet-5-5" }, cwd: dir } } as never);
      await h.close(BACKGROUND_CONTEXT);
      expect(storedProviderIds(file)).toContain("anthropic");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
