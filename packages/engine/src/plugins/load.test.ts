import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createAdapter, registerWarm, warmFor } from "../providers/adapters/index.js";
import { loadPlugins, loadWolfPlugins, pluginCatalog, pluginLabel } from "./index.js";
import { PROVIDER_FACTORIES } from "../providers/index.js";
import { LlmInfraError, OutputTruncatedError } from "../providers/adapters/errors.js";

const dir = mkdtempSync(join(tmpdir(), "plugins-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Writes <dir>/<id>/{package.json,index.js}; `code` is the ESM entry. */
function plugin(id: string, manifest: Record<string, unknown>, code: string) {
  mkdirSync(join(dir, id), { recursive: true });
  writeFileSync(join(dir, id, "package.json"), JSON.stringify({ name: id, wolfpack: { entry: "./index.js", ...manifest } }));
  writeFileSync(join(dir, id, "index.js"), code);
}
const echo = (apiVersion = 1) => `export default { apiVersion: ${apiVersion},
  createProvider: (ctx) => ({ provider: { id: "fixture-echo", seenEnv: ctx.env } }),
  createEngineAdapter: () => ({ name: "fixture-adapter" }) };`;

describe("loadPlugins", () => {
  it("registers an enabled plug-in's provider and engine adapter, handing it only its requiredEnv", async () => {
    plugin("fixture-echo", { apiVersion: 1, requiredEnv: ["FIXTURE_TOKEN"], providers: ["fixture-echo"], engineProviders: ["fixture-echo"] }, echo());
    const env = { FIXTURE_TOKEN: "tok", ANTHROPIC_API_KEY: "sk-secret" };
    await loadPlugins({ enabled: ["fixture-echo"], dir, env });
    const handle = PROVIDER_FACTORIES["fixture-echo"]!({ cwd: "/w", env }) as any;
    expect(handle.provider.seenEnv).toEqual({ FIXTURE_TOKEN: "tok" });
    expect(createAdapter({ provider: "fixture-echo", defaultModel: "m" } as any)).toEqual({ name: "fixture-adapter" });
  });

  it("loads a plug-in only when wolf.yaml lists it under plugins:", async () => {
    plugin("fixture-boom", { apiVersion: 1, providers: ["fixture-boom"] }, `throw new Error("imported");`);
    const load = async (yaml: string) => {
      const home = mkdtempSync(join(dir, "wolf-"));
      writeFileSync(join(home, "wolf.yaml"), yaml);
      return loadWolfPlugins({ env: { WOLF_DEN: join(home, "den"), WOLFPACK_PLUGINS_DIR: dir } });
    };
    await expect(load("name: w\n")).resolves.toEqual([]);
    await expect(load("name: w\nplugins: [fixture-boom]\n")).rejects.toThrow("Plug-in fixture-boom failed to load (imported).");
    await expect(load("name: w\nplugins: fixture-boom\n")).rejects.toThrow("plugins must be a list");
  });

  it("refuses a plug-in whose entry or folder leads outside the plug-ins folder", async () => {
    writeFileSync(join(dir, "outside.js"), "export default { apiVersion: 1 };");
    plugin("fixture-up", { apiVersion: 1, entry: "../outside.js" }, "");
    await expect(loadPlugins({ enabled: ["fixture-up"], dir, env: {} })).rejects.toThrow("Plug-in fixture-up: entry must be inside its folder.");
    const away = mkdtempSync(join(tmpdir(), "plugins-away-"));
    try {
      writeFileSync(join(away, "package.json"), JSON.stringify({ wolfpack: { apiVersion: 1, entry: "./index.js" } }));
      writeFileSync(join(away, "index.js"), "export default { apiVersion: 1 };");
      symlinkSync(away, join(dir, "fixture-link"));
      await expect(loadPlugins({ enabled: ["fixture-link"], dir, env: {} })).rejects.toThrow(
        "Plug-in fixture-link: its folder must be inside the plug-ins folder.",
      );
    } finally {
      rmSync(away, { recursive: true, force: true });
    }
    await expect(loadPlugins({ enabled: ["../x"], dir, env: {} })).rejects.toThrow("is not valid");
  });

  it("gives the engine adapter a narrowed env and no apiKey unless ANTHROPIC_API_KEY is declared", async () => {
    const code = `export default { apiVersion: 1, createEngineAdapter: (c) => ({ seen: c }) };`;
    plugin("fixture-nokey", { apiVersion: 1, requiredEnv: ["FIXTURE_TOKEN"], engineProviders: ["fixture-nokey"] }, code);
    plugin("fixture-key", { apiVersion: 1, requiredEnv: ["ANTHROPIC_API_KEY"], engineProviders: ["fixture-key"] }, code);
    const env = { FIXTURE_TOKEN: "tok", ANTHROPIC_API_KEY: "sk-secret", OTHER: "x" };
    await loadPlugins({ enabled: ["fixture-nokey", "fixture-key"], dir, env });
    const a = createAdapter({ provider: "fixture-nokey", apiKey: "sk-secret", defaultModel: "m" } as any) as any;
    expect(a.seen).toMatchObject({ env: { FIXTURE_TOKEN: "tok" }, config: { provider: "fixture-nokey", defaultModel: "m" } });
    expect(Object.keys(a.seen).sort()).toEqual(["config", "env", "kit"]);
    const b = createAdapter({ provider: "fixture-key", apiKey: "sk-secret", defaultModel: "m" } as any) as any;
    expect(b.seen.config.apiKey).toBe("sk-secret");
  });

  it("hands a plug-in the engine's own error classes, so the sweep's instanceof checks recognise what it throws", async () => {
    plugin(
      "fixture-kit",
      { apiVersion: 1, engineProviders: ["fixture-kit"] },
      `export default { apiVersion: 1, createEngineAdapter: (c) => ({ kit: c.kit }) };`,
    );
    await loadPlugins({ enabled: ["fixture-kit"], dir, env: {} });
    const { kit } = createAdapter({ provider: "fixture-kit", defaultModel: "m" } as any) as any;
    expect(kit.errors.LlmInfraError).toBe(LlmInfraError);
    expect(kit.errors.OutputTruncatedError).toBe(OutputTruncatedError);
    expect(typeof kit.guardStreams).toBe("function");
  });

  it("rejects an engine adapter id that clashes with a built-in, and a provider id that is already registered", async () => {
    plugin("fixture-eclash", { apiVersion: 1, engineProviders: ["anthropic"] }, echo());
    await expect(loadPlugins({ enabled: ["fixture-eclash"], dir, env: {} })).rejects.toThrow(
      'Plug-in fixture-eclash: engine adapter "anthropic" is already registered; rename the engine provider.',
    );
    plugin("fixture-lclash", { apiVersion: 1, providers: ["claude-stateless"] }, echo());
    await expect(loadPlugins({ enabled: ["fixture-lclash"], dir, env: {} })).rejects.toThrow(/claude-stateless.*already registered/);
  });

  it("rejects a manifest whose lists are not arrays of strings", async () => {
    plugin("fixture-badlist", { apiVersion: 1, providers: "x" }, echo());
    await expect(loadPlugins({ enabled: ["fixture-badlist"], dir, env: {} })).rejects.toThrow(
      'Plug-in fixture-badlist: "providers" in its wolfpack manifest must be an array of strings.',
    );
  });

  it("rejects a plug-in built for another plug-in API", async () => {
    plugin("fixture-v2", { apiVersion: 2, providers: ["fixture-v2"] }, echo(2));
    await expect(loadPlugins({ enabled: ["fixture-v2"], dir, env: {} })).rejects.toThrow(
      "Plug-in fixture-v2 was built for plug-in API 2; this Wolfpack needs 1.",
    );
  });

  it("rejects a plug-in whose required env is missing", async () => {
    plugin("fixture-env", { apiVersion: 1, requiredEnv: ["FIXTURE_MISSING"], providers: ["fixture-env"] }, echo());
    await expect(loadPlugins({ enabled: ["fixture-env"], dir, env: {} })).rejects.toThrow("Plug-in fixture-env needs FIXTURE_MISSING; set it and restart.");
  });

  it("optionalEnv names are passed when set and never required", async () => {
    plugin("fixture-opt", { apiVersion: 1, optionalEnv: ["FIXTURE_OPT"], providers: ["fixture-opt"] }, echo());
    await loadPlugins({ enabled: ["fixture-opt"], dir, env: { FIXTURE_OPT: "yes", OTHER: "no" } });
    expect((PROVIDER_FACTORIES["fixture-opt"]!({ cwd: "/w", env: {} }) as any).provider.seenEnv).toEqual({ FIXTURE_OPT: "yes" });
    plugin("fixture-opt2", { apiVersion: 1, optionalEnv: ["FIXTURE_OPT"], providers: ["fixture-opt2"] }, echo());
    await loadPlugins({ enabled: ["fixture-opt2"], dir, env: {} });
    expect((PROVIDER_FACTORIES["fixture-opt2"]!({ cwd: "/w", env: {} }) as any).provider.seenEnv).toEqual({});
  });

  it("refuses a provider id reserved for the legacy fold, even when no built-in registers it", async () => {
    plugin("fixture-legacy", { apiVersion: 1, providers: ["claude-bridge"] }, echo());
    await expect(loadPlugins({ enabled: ["fixture-legacy"], dir, env: {} })).rejects.toThrow(/claude-bridge.*reserved legacy/);
  });

  it("rejects a provider id that clashes with a built-in", async () => {
    plugin("fixture-clash", { apiVersion: 1, providers: ["claude-stateless"] }, echo());
    await expect(loadPlugins({ enabled: ["fixture-clash"], dir, env: {} })).rejects.toThrow(/claude-stateless.*already registered/);
  });

  it("keeps a plug-in's manifest label (default: its id) and catalog, and refuses a catalog for a provider it does not register", async () => {
    const withCatalog = (rows: string) => `export default { apiVersion: 1, createProvider: () => ({}), catalog: () => [${rows}] };`;
    const row = (p: string) => `{ provider: "${p}", label: "Fixture Co", models: [{ id: "m1", label: "M One", price: { input: 1, output: 5 } }] }`;
    plugin("fixture-cat", { apiVersion: 1, label: "Fixture Cat", providers: ["fixture-cat"] }, withCatalog(row("fixture-cat")));
    plugin("fixture-nolabel", { apiVersion: 1, providers: ["fixture-nolabel"] }, echo());
    await loadPlugins({ enabled: ["fixture-cat", "fixture-nolabel"], dir, env: {} });
    expect(pluginLabel("fixture-cat")).toBe("Fixture Cat");
    expect(pluginLabel("fixture-nolabel")).toBe("fixture-nolabel");
    expect(pluginLabel("anthropic")).toBeUndefined();
    expect(pluginCatalog()).toContainEqual({
      provider: "fixture-cat",
      label: "Fixture Co",
      models: [{ id: "m1", label: "M One", price: { input: 1, output: 5 } }],
    });

    plugin("fixture-badcat", { apiVersion: 1, providers: ["fixture-badcat"] }, withCatalog(row("someone-else")));
    await expect(loadPlugins({ enabled: ["fixture-badcat"], dir, env: {} })).rejects.toThrow(
      'Plug-in fixture-badcat: its catalog lists provider "someone-else", which its manifest does not declare under providers.',
    );
    plugin(
      "fixture-badrow",
      { apiVersion: 1, providers: ["fixture-badrow"] },
      withCatalog(`{ provider: "fixture-badrow", label: "X", models: [{ id: "", label: "n" }] }`),
    );
    await expect(loadPlugins({ enabled: ["fixture-badrow"], dir, env: {} })).rejects.toThrow(/Plug-in fixture-badrow: its catalog is not valid/);
  });

  it("rejects a manifest label that is empty, not a string or over 64 characters", async () => {
    for (const [n, label] of [
      ["empty", " "],
      ["num", 5],
      ["long", "x".repeat(65)],
    ] as const) {
      plugin(`fixture-label-${n}`, { apiVersion: 1, label, providers: [`fixture-label-${n}`] }, echo());
      await expect(loadPlugins({ enabled: [`fixture-label-${n}`], dir, env: {} })).rejects.toThrow(
        '"label" in its wolfpack manifest must be a non-empty string of at most 64 characters',
      );
    }
  });

  it("a refused load leaves every registry clean, and a retry after the fix succeeds", async () => {
    const code = `export default { apiVersion: 1, createProvider: () => ({}), createEngineAdapter: () => ({}), warm: async () => {} };`;
    plugin("fixture-rb", { apiVersion: 1, providers: ["fixture-rb"], engineProviders: ["anthropic"] }, code);
    await expect(loadPlugins({ enabled: ["fixture-rb"], dir, env: {} })).rejects.toThrow(/anthropic.*already registered/);
    expect(PROVIDER_FACTORIES["fixture-rb"]).toBeUndefined();
    expect(warmFor("fixture-rb")).toBeUndefined();
    expect(pluginLabel("fixture-rb")).toBeUndefined();
    plugin("fixture-rb", { apiVersion: 1, providers: ["fixture-rb"], engineProviders: ["fixture-rb"] }, code);
    await loadPlugins({ enabled: ["fixture-rb"], dir, env: {} });
    expect(PROVIDER_FACTORIES["fixture-rb"]).toBeTypeOf("function");
    expect(warmFor("fixture-rb")).toBeTypeOf("function");
  });

  it("refuses to overwrite an existing warm-up and registers nothing of the plug-in", async () => {
    const existing = async () => {};
    registerWarm("fixture-wc", existing);
    plugin("fixture-wc", { apiVersion: 1, providers: ["fixture-wc"] }, `export default { apiVersion: 1, createProvider: () => ({}), warm: async () => {} };`);
    await expect(loadPlugins({ enabled: ["fixture-wc"], dir, env: {} })).rejects.toThrow('a warm-up for "fixture-wc" is already registered');
    expect(warmFor("fixture-wc")).toBe(existing);
    expect(PROVIDER_FACTORIES["fixture-wc"]).toBeUndefined();
  });

  it("loading the same plug-in twice registers it once and does not throw", async () => {
    plugin("fixture-twice", { apiVersion: 1, providers: ["fixture-twice"] }, echo());
    await loadPlugins({ enabled: ["fixture-twice"], dir, env: {} });
    await expect(loadPlugins({ enabled: ["fixture-twice"], dir, env: {} })).resolves.toEqual(["fixture-twice"]);
  });
});
