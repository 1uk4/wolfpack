import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSocketPath, defaultWolvesRoot, discoverWolves, loadWolfConfig, WolfConfigError } from "./load.js";
import { applyWolfMemoryModel, applyWolfTierOverrides, resolveWolfModel, TierResolutionError } from "./tiers.js";
import { registerAdapter, unregisterAdapter } from "../../providers/adapters/registry.js";
import { STARTER_PACK_MODELS, detectWolfLocation, engineSteps, regenerateWolfModelsFile, resolveModelTable, type ModelTable } from "../../models/tiers.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wolfconfig-"));
});
afterEach(() => {
  unregisterAdapter("fixture-plugin");
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function wolf(name: string, yaml: string): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "wolf.yaml");
  fs.writeFileSync(file, yaml);
  return file;
}

describe("loadWolfConfig", () => {
  it("reads identity (expanded) without an unknown-field warning", () => {
    const load = (y: string) => loadWolfConfig(wolf("i", y), { home: "/h" });
    expect(load("name: p\n").config.identity.file).toBeUndefined();
    const r = load("name: p\nidentity: ~/me/AGENTS.md\n");
    expect(r.config.identity.file).toBe("/h/me/AGENTS.md");
    expect(r.warnings).toEqual([]);
  });

  it("reads prompts.structuredOutput (string, false, or unset) without an unknown-field warning", () => {
    const load = (y: string) => loadWolfConfig(wolf("p", y), { home: "/h" });
    expect(load("name: p\n").config.prompts).toEqual({});
    expect(load("name: p\nprompts:\n  structuredOutput: custom\n").config.prompts.structuredOutput).toBe("custom");
    const off = load("name: p\nprompts:\n  structuredOutput: false\n");
    expect(off.config.prompts.structuredOutput).toBe(false);
    expect(off.warnings.filter((w) => w.includes("prompts"))).toEqual([]);
    // unknown nested prompts keys are ignored, not an error
    const extra = load("name: p\nprompts:\n  other: x\n  structuredOutput: custom\n");
    expect(extra.config.prompts).toEqual({ structuredOutput: "custom" });
  });

  it("color loads as config.color (what workerd announces to the hub); absent leaves it unset", () => {
    const load = (y: string) => loadWolfConfig(wolf("c", y), { home: "/h" });
    expect(load("name: p\ncolor: blue\n").config.color).toBe("blue");
    expect(load("name: p\n").config).not.toHaveProperty("color");
  });
  it("memory.hubKb: true loads as config.memory.hubKb; absent leaves it unset", () => {
    expect(loadWolfConfig(wolf("hk", "name: hk\nextensions: [memory]\nmemory:\n  live: true\n  hubKb: true\n"), { home: "/h" }).config.memory.hubKb).toBe(true);
    expect(loadWolfConfig(wolf("nk", "name: nk\nextensions: [memory]\nmemory:\n  live: true\n"), { home: "/h" }).config.memory.hubKb).toBeUndefined();
  });
  it("memory.workLog / subagentMemory / generalToDen reach config.memory (what wolfd hands the memory extension) and absent ones stay unset", () => {
    const r = loadWolfConfig(wolf("fl", "name: fl\nextensions: [memory]\nmemory:\n  workLog: append\n  subagentMemory: on\n  generalToDen: true\n"), {
      home: "/h",
    });
    expect(r.config.memory).toMatchObject({ workLog: "append", subagentMemory: "on", generalToDen: true });
    expect(r.warnings.filter((w) => /workLog|subagentMemory|generalToDen/.test(w))).toEqual([]);
    const none = loadWolfConfig(wolf("nf", "name: nf\nextensions: [memory]\nmemory:\n  live: true\n"), { home: "/h" }).config.memory;
    expect([none.workLog, none.subagentMemory, none.generalToDen]).toEqual([undefined, undefined, undefined]);
  });
  it("warns when memory settings exist but the memory extension is not listed", () => {
    const warn = (yaml: string) =>
      loadWolfConfig(wolf("w", yaml), { home: "/h" }).warnings.filter((w) => w.includes("memory configured but not in extensions: memory is off"));
    expect(warn("name: w\nmemory:\n  defaultDomain: x\nworkspaces: [x]\n")).toHaveLength(1);
    expect(warn("name: w\nsandbox: { root: /tmp/dev }\n")).toHaveLength(1);
    expect(warn("name: w\nmemory:\n  live: true\n")).toHaveLength(1);
    expect(warn("name: w\nmemory:\n  live: true\nextensions: [memory]\n")).toHaveLength(0);
    expect(warn("name: w\nmemory:\n  live: true\nextensions: [wolfpack-memory]\n")).toHaveLength(0);
    expect(warn("name: w\n")).toHaveLength(0);
  });

  it("loads a wolf.yaml that still has Telegram settings, naming the ignored block without its values", () => {
    const yaml = "name: tg\nextensions: [memory, telegram]\ntelegram:\n  ownerId: 4242424242\n  tokenEnv: OLD_BOT_TOKEN\n";
    const r = loadWolfConfig(wolf("tg", yaml), { home: "/h" });
    expect(r.config.extensions).toEqual(["memory", "telegram"]);
    expect(r.warnings).toEqual([expect.stringContaining('unknown field "telegram" ignored')]);
    expect(r.warnings.join()).not.toMatch(/4242424242|OLD_BOT_TOKEN/);
  });

  it("v2 minimal: applies defaults", () => {
    const file = wolf("a", "name: a\n");
    const { config, warnings } = loadWolfConfig(file, { home: "/h" });
    expect(warnings).toEqual([]);
    expect(config.identity).toEqual({ id: "a", name: "a", domains: [] });
    expect(config.capability.tools).toEqual(["coding"]);
    expect(config.capability.workspace).toBe(path.dirname(file));
    expect(config.den).toBe(path.join(path.dirname(file), "den"));
    expect(config.serve.socket).toBe("/h/.wolfpack/run/a.sock");
    expect(config.serve.port).toBeUndefined();
  });

  it("memory.consolidation: pi's thresholds by default, overridable per key", () => {
    const d = loadWolfConfig(wolf("c1", "name: c1\n"), { home: "/h" }).config.memory.consolidation;
    expect(d).toEqual({ threshold: 20000, poolTarget: 10000, trigger: "hybrid", interval: "4h", maxTopics: 40, timeoutMs: 360000 });
    const o = loadWolfConfig(wolf("c2", "name: c2\nmemory:\n  consolidation:\n    threshold: 500\n    trigger: manual\n    maxTopics: 12\n"), { home: "/h" })
      .config.memory.consolidation;
    expect(o).toEqual({ threshold: 500, poolTarget: 10000, trigger: "manual", interval: "4h", maxTopics: 12, timeoutMs: 360000 });
    expect(
      loadWolfConfig(wolf("c4", "name: c4\nmemory:\n  consolidation:\n    timeoutMs: 600000\n"), { home: "/h" }).config.memory.consolidation.timeoutMs,
    ).toBe(600000);
    expect(() => loadWolfConfig(wolf("c5", "name: c5\nmemory:\n  consolidation:\n    timeoutMs: 1000\n"), { home: "/h" })).toThrow(WolfConfigError);
    expect(() => loadWolfConfig(wolf("c3", "name: c3\nmemory:\n  consolidation:\n    interval: soon\n"), { home: "/h" })).toThrow(WolfConfigError);
  });

  it("v2 full", () => {
    const file = wolf(
      "b",
      `id: xyz
name: b
workspaces: [personal, wolfpack]
tools: [coding]
tiers:
  fast: { model: claude-sonnet-5-5, thinking: low }
cwd: ~/Code/proj
serve:
  socket: run/b.sock
  port: 7421
`,
    );
    const { config, warnings } = loadWolfConfig(file, { home: "/h" });
    expect(warnings).toEqual([]);
    expect(config.identity).toEqual({ id: "xyz", name: "b", domains: ["personal", "wolfpack"] });
    expect(config.capability.workspace).toBe("/h/Code/proj");
    expect(config.capability.tiers?.fast).toEqual({ model: "claude-sonnet-5-5", thinking: "low" });
    expect(config.serve).toEqual({ socket: path.join(path.dirname(file), "run/b.sock"), port: 7421 });
  });

  it("legacy file parses with warnings", () => {
    const file = wolf(
      "c",
      `id: ddkyhT
name: c
runtime: pi-durable
profile: worker
role: c
workspaces: [personal]
extensions: [memory, ask]
`,
    );
    const { config, warnings } = loadWolfConfig(file);
    expect(config.identity.id).toBe("ddkyhT");
    expect(config.identity.domains).toEqual(["personal"]);
    expect(config.extensions).toEqual(["memory", "ask"]);
    expect(warnings).toHaveLength(3);
    expect(warnings.join("\n")).toMatch(/"runtime" is ignored/);
    expect(warnings.join("\n")).toMatch(/"profile"/);
    expect(warnings.join("\n")).not.toMatch(/"extensions"/);
  });

  it("a legacy key fails loudly, naming the key to rename it to", () => {
    expect(() => loadWolfConfig(wolf("old", "name: old\ndomains: [personal]\n"))).toThrow("wolf.yaml uses `domains:`; rename it to `workspaces:`");
    expect(() => loadWolfConfig(wolf("oldcwd", "name: oldcwd\nworkspace: ~/Code/proj\n"))).toThrow("wolf.yaml uses `workspace:`; rename it to `cwd:`");
    expect(() => loadWolfConfig(wolf("wt", "name: wt\nworkspaces:\n  root: /r\n"))).toThrow(
      "wolf.yaml uses a `workspaces:` mapping (root, autosquash); rename it to `worktree:`",
    );
  });

  it("`workspaces:` as an array is the domain list, without a warning", () => {
    const { config, warnings } = loadWolfConfig(wolf("arr", "name: arr\nworkspaces: [a, b]\n"), { home: "/h" });
    expect(config.identity.domains).toEqual(["a", "b"]);
    expect(warnings).toEqual([]);
  });

  it("runtime: pi is rejected with a pointer to pi-durable", () => {
    expect(() => loadWolfConfig(wolf("p", "name: p\nruntime: pi\n"))).toThrow(/terminal pi runtime was removed; use pi-durable/);
  });

  it("broken yaml → WolfConfigError", () => {
    const file = wolf("d", "name: [unclosed\n  : :\n");
    expect(() => loadWolfConfig(file)).toThrow(WolfConfigError);
  });

  it("schema violations → WolfConfigError naming the field", () => {
    expect(() => loadWolfConfig(wolf("e", "workspaces: [x]\n"))).toThrow(/name/);
    expect(() => loadWolfConfig(wolf("f", "name: f\nserve: { port: 99999 }\n"))).toThrow(/serve\.port/);
  });

  it("missing file → WolfConfigError", () => {
    expect(() => loadWolfConfig(path.join(tmp, "nope.yaml"))).toThrow(WolfConfigError);
  });
});

describe("discoverWolves", () => {
  it("finds */wolf.yaml, reports broken ones, skips dirs without one", () => {
    wolf("good", "name: good\n");
    wolf("legacy", "name: legacy\nruntime: pi-durable\n");
    wolf("bad", "name: [oops\n");
    fs.mkdirSync(path.join(tmp, "empty"));
    fs.writeFileSync(path.join(tmp, "stray.txt"), "x");
    const { wolves, errors } = discoverWolves(tmp);
    expect(wolves.map((w) => w.config.identity.name)).toEqual(["good", "legacy"]);
    expect(wolves[1].warnings).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0].file).toContain(path.join("bad", "wolf.yaml"));
  });

  it("missing root yields nothing", () => {
    expect(discoverWolves(path.join(tmp, "absent"))).toEqual({ wolves: [], errors: [] });
  });
});

describe("resolveWolfModel", () => {
  const apiTable: ModelTable = resolveModelTable({
    pack: { ...STARTER_PACK_MODELS, transport: { local: "api", vps: "api" } },
    location: "local",
  });
  const cfg = (tiers?: object) => loadWolfConfig(wolf("t", `name: t\n${tiers ? "tiers: " + JSON.stringify(tiers) : ""}\n`)).config;

  it("resolves api tiers", () => {
    const r = resolveWolfModel(cfg(), "smart", apiTable);
    expect(r).toMatchObject({ tier: "smart", modelId: "claude-sonnet-5-5", transport: "api", fellBack: false, overridden: false });
    expect(r.piModel).toBe("anthropic/claude-sonnet-5-5");
  });

  it("wolf tiers override model and thinking", () => {
    const r = resolveWolfModel(cfg({ fast: { model: "claude-sonnet-5-5", thinking: "low" } }), "fast", apiTable);
    expect(r).toMatchObject({ modelId: "claude-sonnet-5-5", thinking: "low", overridden: true });
  });

  it("resolves the default transport to the anthropic provider, and reads a stored subscription transport as plugin", () => {
    const t = resolveModelTable({ pack: STARTER_PACK_MODELS, location: "local" });
    expect(t.transport).toBe("api");
    expect(resolveWolfModel(cfg(), "main", t)).toMatchObject({
      transport: "api",
      provider: "anthropic",
      piModel: "anthropic/claude-opus-5-5",
      overridden: false,
    });
    const old = { ...t, transport: "api" } as unknown as ModelTable;
    expect(resolveWolfModel(cfg(), "main", old).provider).toBe("anthropic");
    const over = resolveWolfModel(cfg({ main: { model: "claude-haiku-5-5" } }), "main", t);
    expect(over).toMatchObject({ provider: "anthropic", piModel: "anthropic/claude-haiku-5-5", overridden: true });
  });

  it("rejects unknown transports", () => {
    const bad = { ...resolveModelTable({ pack: STARTER_PACK_MODELS, location: "local" }), transport: "carrier-pigeon" } as unknown as ModelTable;
    expect(() => resolveWolfModel(cfg(), "main", bad)).toThrow(TierResolutionError);
  });

  it("reads a models.json file path", () => {
    const f = path.join(tmp, "models.json");
    fs.writeFileSync(f, JSON.stringify(apiTable));
    expect(resolveWolfModel(cfg(), "main", f).modelId).toBe("claude-opus-5-5");
  });

  it("missing tier falls back to main", () => {
    const partial = structuredClone(apiTable);
    delete (partial.tiers as Record<string, unknown>).fast;
    const r = resolveWolfModel(cfg(), "fast", partial);
    expect(r).toMatchObject({ requestedTier: "fast", tier: "main", fellBack: true, modelId: "claude-opus-5-5" });
  });

  it("unknown tier name is an error", () => {
    expect(() => resolveWolfModel(cfg(), "ultra", apiTable)).toThrow(/Unknown tier/);
  });
});

describe("applyWolfTierOverrides", () => {
  const table = (): ModelTable => resolveModelTable({ pack: STARTER_PACK_MODELS, wolf: undefined, location: "local" });
  const cfg = (tiers?: object) => ({ capability: { tools: [], workspace: "/w", ...(tiers ? { tiers } : {}) } }) as never;

  it("no overrides: the same table", () => {
    const t = table();
    expect(applyWolfTierOverrides(t, cfg())).toBe(t);
  });

  it("overrides model/thinking per tier, leaves the rest, does not mutate", () => {
    const t = table();
    const before = JSON.stringify(t);
    const out = applyWolfTierOverrides(t, cfg({ fast: { model: "m-fast", thinking: "low" } }));
    expect(out.tiers.fast.model).toBe("m-fast");
    expect(out.tiers.fast.thinking).toBe("low");
    expect(out.tiers.fast.piModel.endsWith("/m-fast")).toBe(true);
    expect(out.tiers.smart).toEqual(t.tiers.smart);
    expect(JSON.stringify(t)).toBe(before);
  });
});

describe("wolf.yaml memory.model", () => {
  const base = () => resolveModelTable({ pack: STARTER_PACK_MODELS, wolf: undefined, location: "vps" });
  const cfg = (model?: string) => ({ identity: { name: "librarian" }, memory: { ...(model ? { model } : {}) } }) as never;

  it("is read from wolf.yaml, and absent when not set", () => {
    expect(loadWolfConfig(wolf("mm", "name: mm\nmemory:\n  model: claude-opus-5-5\n"), { home: "/h" }).config.memory.model).toBe("claude-opus-5-5");
    expect(loadWolfConfig(wolf("mm2", "name: mm2\n"), { home: "/h" }).config.memory.model).toBeUndefined();
  });

  it("replaces the smart tier's model and piModel; the fast and main tiers stay", () => {
    const b = base();
    const out = applyWolfMemoryModel(b, cfg("claude-opus-5-5"));
    expect(out.tiers.smart.model).toBe("claude-opus-5-5");
    expect(out.tiers.smart.piModel).toBe("anthropic/claude-opus-5-5");
    expect(out.tiers.fast).toEqual(b.tiers.fast);
    expect(out.tiers.main).toEqual(b.tiers.main);
  });

  it("the steps on the smart tier use it and the quick steps keep the fast model", () => {
    const steps = engineSteps(applyWolfMemoryModel(base(), cfg("claude-opus-5-5")));
    for (const s of ["consolidate", "distill", "workRecord", "workDistill", "workTidy", "produce"] as const) expect(steps[s].model).toBe("claude-opus-5-5");
    for (const s of ["classify", "workLog", "workCompact"] as const) expect(steps[s].model).toBe("claude-haiku-5-5");
  });

  it("leaves the table alone, and logs the wolf and model id, when the smart tier is not an Anthropic one", () => {
    const b = base();
    b.tiers.smart = { ...b.tiers.smart, provider: "openai", piProvider: "openai", piModel: "openai/gpt-x", model: "gpt-x" };
    const lines: string[] = [];
    const out = applyWolfMemoryModel(b, cfg("claude-opus-5-5"), (l) => lines.push(l));
    expect(out.tiers.smart.model).toBe("gpt-x");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("librarian");
    expect(lines[0]).toContain("claude-opus-5-5");
  });

  it("no memory.model: the same table", () => {
    const b = base();
    expect(applyWolfMemoryModel(b, cfg())).toBe(b);
  });
});

describe("wolf.yaml models:", () => {
  const YAML = "name: m\nmodels:\n  smart:\n    provider: anthropic\n    model: claude-sonnet-5-5\n";
  const packFile = () => {
    const f = path.join(tmp, "pack.yaml");
    fs.writeFileSync(
      f,
      "models:\n  main: { model: claude-opus-5-5 }\n  smart: { model: claude-sonnet-5-5 }\n  fast: { model: claude-haiku-5-5 }\n  transport: { local: api, vps: api }\n",
    );
    return f;
  };

  it("is a known key: typed, no unknown-field warning", () => {
    const r = loadWolfConfig(wolf("mk", YAML), { home: "/h" });
    expect(r.warnings).toEqual([]);
    expect(r.config.capability.models).toEqual({ smart: { provider: "anthropic", model: "claude-sonnet-5-5" } });
  });

  it("rejects a non-string provider", () => {
    expect(() => loadWolfConfig(wolf("bad", "name: b\nmodels:\n  smart:\n    provider: 3\n"), { home: "/h" })).toThrow(WolfConfigError);
  });

  it("regenerates models.json: writes, then is idempotent", () => {
    const file = wolf("local/rg", YAML);
    const cfg = loadWolfConfig(file, { home: "/h" }).config;
    const pack = packFile();
    const first = regenerateWolfModelsFile({ wolfYaml: file, models: cfg.capability.models, packConfigFile: pack });
    expect(first.status).toBe("written");
    const written = JSON.parse(fs.readFileSync(first.path, "utf8")) as ModelTable;
    expect(written.tiers.smart.piModel).toBe("anthropic/claude-sonnet-5-5");
    const mtime = fs.statSync(first.path).mtimeMs;
    expect(regenerateWolfModelsFile({ wolfYaml: file, models: cfg.capability.models, packConfigFile: pack }).status).toBe("unchanged");
    expect(fs.statSync(first.path).mtimeMs).toBe(mtime);
    expect(fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("leaves models.json alone without a models: block", () => {
    const file = wolf("local/nb", "name: n\n");
    const mj = path.join(path.dirname(file), "models.json");
    fs.writeFileSync(mj, "keep");
    const cfg = loadWolfConfig(file, { home: "/h" }).config;
    expect(regenerateWolfModelsFile({ wolfYaml: file, models: cfg.capability.models, packConfigFile: packFile() }).status).toBe("no-models-block");
    expect(fs.readFileSync(mj, "utf8")).toBe("keep");
  });

  it("never rewrites models.json when the wolf's location cannot be detected", () => {
    const file = wolf("vps/x", YAML);
    const mj = path.join(path.dirname(file), "models.json");
    fs.writeFileSync(mj, "keep");
    const cfg = loadWolfConfig(file, { home: "/h" }).config;
    const r = regenerateWolfModelsFile({ wolfYaml: file, models: cfg.capability.models, packConfigFile: packFile() });
    expect(r.status).toBe("unknown-location");
    expect(fs.readFileSync(mj, "utf8")).toBe("keep");
  });

  it("regenerates models.json for a VPS wolf (wolf-<id> under the home root) that has a models: block", () => {
    vi.stubEnv("WOLFPACK_HOME_ROOT", path.join(tmp, "home"));
    const file = wolf("home/wolf-abc", YAML);
    const mj = path.join(path.dirname(file), "models.json");
    fs.writeFileSync(mj, "stale");
    const cfg = loadWolfConfig(file, { home: "/h" }).config;
    const r = regenerateWolfModelsFile({ wolfYaml: file, models: cfg.capability.models, packConfigFile: packFile() });
    expect(r.status).toBe("written");
    const t = JSON.parse(fs.readFileSync(mj, "utf8")) as ModelTable;
    expect(t.location).toBe("vps");
    expect(t.tiers.smart.piModel).toBe("anthropic/claude-sonnet-5-5");
  });

  it("regenerates a VPS wolf's tiers from wolf.yaml alone when every tier names a plug-in provider and the pack has no models: block", () => {
    vi.stubEnv("WOLFPACK_HOME_ROOT", path.join(tmp, "home"));
    registerAdapter("fixture-plugin", () => ({}) as never);
    const tier = (m: string) => `    provider: fixture-plugin\n    model: ${m}\n`;
    const file = wolf(
      "home/wolf-px",
      `name: px\nplugins: [fixture-plugin]\nmodels:\n  main:\n${tier("m-main")}  smart:\n${tier("m-smart")}  fast:\n${tier("m-fast")}`,
    );
    const cfg = loadWolfConfig(file, { home: "/h" }).config;
    const r = regenerateWolfModelsFile({ wolfYaml: file, models: cfg.capability.models, packConfigFile: path.join(tmp, "no-pack.yaml") });
    expect(r.status).toBe("written");
    const t = JSON.parse(fs.readFileSync(r.path, "utf8")) as ModelTable;
    expect(t.location).toBe("vps");
    expect(t.tiers.main).toMatchObject({ provider: "fixture-plugin", piProvider: "fixture-plugin", piModel: "fixture-plugin/m-main" });
    expect(t.tiers.smart).toMatchObject({ provider: "fixture-plugin", piProvider: "fixture-plugin", piModel: "fixture-plugin/m-smart" });
    expect(t.tiers.fast).toMatchObject({ provider: "fixture-plugin", piProvider: "fixture-plugin", piModel: "fixture-plugin/m-fast" });
    expect(t.warnings).toContain("no pack models: block; tiers resolved from wolf.yaml alone");
  });

  it("leaves a VPS wolf's models.json alone without a models: block", () => {
    const file = wolf("home/wolf-nb", "name: n\n");
    const mj = path.join(path.dirname(file), "models.json");
    fs.writeFileSync(mj, "keep");
    const cfg = loadWolfConfig(file, { home: "/h" }).config;
    expect(regenerateWolfModelsFile({ wolfYaml: file, models: cfg.capability.models, packConfigFile: packFile() }).status).toBe("no-models-block");
    expect(fs.readFileSync(mj, "utf8")).toBe("keep");
  });

  it("detects location from the layout, and a shipped vps table wins", () => {
    expect(detectWolfLocation(wolf("local/d", "name: d\n"))).toBe("local");
    const v = wolf("local/v", "name: v\n");
    fs.writeFileSync(path.join(path.dirname(v), "models.json"), '{"location":"vps"}');
    expect(detectWolfLocation(v)).toBe("vps");
    expect(detectWolfLocation(wolf("elsewhere/e", "name: e\n"))).toBe("unknown");
    // a wolf-<id> dir counts as VPS only directly under the home root
    expect(detectWolfLocation(wolf("tmpish/wolf-test", "name: t\n"))).toBe("unknown");
    vi.stubEnv("WOLFPACK_HOME_ROOT", path.join(tmp, "tmpish"));
    expect(detectWolfLocation(wolf("tmpish/wolf-test", "name: t\n"))).toBe("vps");
    expect(detectWolfLocation(wolf("tmpish/dev-checkout", "name: t\n"))).toBe("unknown");
  });

  it("keeps the old file byte-identical when resolving throws (no pack config)", () => {
    const file = wolf("local/th", YAML);
    const mj = path.join(path.dirname(file), "models.json");
    fs.writeFileSync(mj, "old\n");
    const cfg = loadWolfConfig(file, { home: "/h" }).config;
    expect(() => regenerateWolfModelsFile({ wolfYaml: file, models: cfg.capability.models, packConfigFile: path.join(tmp, "missing.yaml") })).toThrow();
    expect(fs.readFileSync(mj, "utf8")).toBe("old\n");
    expect(fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps the existing mode and reports a replacement", () => {
    const file = wolf("local/md", YAML);
    const mj = path.join(path.dirname(file), "models.json");
    fs.writeFileSync(mj, "old\n");
    fs.chmodSync(mj, 0o640);
    const cfg = loadWolfConfig(file, { home: "/h" }).config;
    const r = regenerateWolfModelsFile({ wolfYaml: file, models: cfg.capability.models, packConfigFile: packFile() });
    expect(r).toMatchObject({ status: "written", replaced: true });
    expect(fs.statSync(mj).mode & 0o777).toBe(0o640);
  });

  it("owner-shaped wolf.yaml resolves to the current models.json: unchanged", () => {
    // Shape of ~/wolves/local/howler/models.json + ~/.wolfpack/config.yaml models: (no secrets there).
    const tier = (model: string, modelSource: string, piProvider: string) => ({
      model,
      modelSource,
      provider: "anthropic",
      piModel: `${piProvider}/${model}`,
      piProvider,
    });
    const fast = { tier: "fast" },
      smart = { tier: "smart" };
    const current = {
      location: "local",
      transport: "api",
      transportSource: "pack",
      tiers: {
        main: tier("claude-opus-5-5", "pack", "anthropic"),
        smart: tier("claude-sonnet-5-5", "wolf", "anthropic"),
        fast: tier("claude-haiku-5-5", "pack", "anthropic"),
      },
      steps: {
        classify: fast,
        consolidate: smart,
        distill: smart,
        workRecord: smart,
        workLog: fast,
        workDistill: smart,
        workCompact: fast,
        produce: smart,
        contradict: fast,
        classifyToSection: fast,
        matchSubject: fast,
        confirmSubject: fast,
        sectionSummary: fast,
        labelSection: fast,
      },
      warnings: [],
    };
    const file = wolf("local/owner", "name: howler\n" + YAML.split("\n").slice(1).join("\n"));
    const mj = path.join(path.dirname(file), "models.json");
    const cfg = loadWolfConfig(file, { home: "/h" }).config;
    const regen = () => regenerateWolfModelsFile({ wolfYaml: file, models: cfg.capability.models, packConfigFile: packFile() });
    // The owner's file today predates the `splitSection` step: the first start adds it (the ONLY difference), then it is stable.
    fs.writeFileSync(mj, JSON.stringify(current, null, 2) + "\n");
    expect(regen().status).toBe("written");
    const after = JSON.parse(fs.readFileSync(mj, "utf8")) as typeof current & { steps: Record<string, unknown> };
    expect(after.steps.splitSection).toEqual({ tier: "fast" });
    delete after.steps.splitSection;
    expect(after.steps.workTidy).toEqual({ tier: "smart" });
    delete after.steps.workTidy;
    expect(after).toEqual(current);
    // With that step present (the current shape) it is `unchanged`.
    expect(regen().status).toBe("unchanged");
  });
});

describe("default paths follow the runtime home", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("an explicit home gives the dev-stack paths, whatever the ambient env says", () => {
    vi.stubEnv("WOLFPACK_HOME", "/ambient/state");
    vi.stubEnv("WOLFPACK_WOLVES_DIR", "/ambient/wolves");
    expect(defaultSocketPath("ada", "/fake")).toBe("/fake/.wolfpack/run/ada.sock");
    expect(defaultWolvesRoot("/fake")).toBe("/fake/wolves/local");
  });
  it("without a home, an unset env gives the paths under HOME", () => {
    vi.stubEnv("HOME", "/fake");
    vi.stubEnv("WOLFPACK_HOME", "");
    vi.stubEnv("WOLFPACK_WOLVES_DIR", "");
    vi.stubEnv("WOLFPACK_WOLVES_ROOT", "");
    expect(defaultSocketPath("ada")).toBe("/fake/.wolfpack/run/ada.sock");
    expect(defaultWolvesRoot()).toBe("/fake/wolves/local");
  });
  it("without a home, the env vars move them", () => {
    vi.stubEnv("WOLFPACK_HOME", "/app/state");
    vi.stubEnv("WOLFPACK_WOLVES_DIR", "/app/wolves");
    expect(defaultSocketPath("ada")).toBe("/app/state/run/ada.sock");
    expect(defaultWolvesRoot()).toBe("/app/wolves");
  });
});
