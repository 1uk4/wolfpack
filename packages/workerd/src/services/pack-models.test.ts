import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PackFileSchema, type PackFile } from "@wolfpack/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { isFreshMachine, provisionModelTable, syncPackModels } from "./pack-models.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const HUB_MODELS = { main: { model: "claude-opus-4-5" }, smart: { model: "claude-sonnet-4-5" }, fast: { model: "claude-haiku-4-5" } };
const pack = (models?: Record<string, unknown>): PackFile =>
  PackFileSchema.parse({ version: 1, revision: 1, pack: { id: "demo", name: "Demo", owner: "owner" }, wolves: {}, ...(models ? { models } : {}) });

function setup(configText?: string) {
  const dir = mkdtempSync(join(tmpdir(), "pack-models-"));
  dirs.push(dir);
  const configFile = join(dir, "config.yaml");
  if (configText !== undefined) writeFileSync(configFile, configText);
  const lines: string[] = [];
  const sync = (p: PackFile, fresh = false) => syncPackModels({ pack: p, configFile, stateDir: dir, fresh, log: (l) => void lines.push(l) });
  const models = () => parse(readFileSync(configFile, "utf8")).models;
  return { configFile, lines, sync, models };
}

describe("syncPackModels", () => {
  it("does nothing when the hub pack has no models:", () => {
    const s = setup("models:\n  main: { model: mine }\n");
    expect(s.sync(pack())).toBe("no-pack-models");
    expect(s.models()).toEqual({ main: { model: "mine" } });
  });

  it("writes the pack's models: into a config with none, keeping the other keys and comments", () => {
    const s = setup("# my machine\nother: 1\n");
    expect(s.sync(pack(HUB_MODELS))).toBe("written");
    expect(s.models()).toEqual(HUB_MODELS);
    const text = readFileSync(s.configFile, "utf8");
    expect(text).toContain("# my machine");
    expect(parse(text).other).toBe(1);
  });

  it("seeds the starter tiers on API keys when neither the pack nor the file has models:, then follows the pack once it has some", () => {
    const s = setup("other: 1\n");
    expect(s.sync(pack(), true)).toBe("seeded");
    expect(s.models()).toMatchObject({ main: { model: expect.any(String) }, transport: { local: "api", vps: "api" } });
    expect(s.sync(pack())).toBe("no-pack-models");
    expect(s.sync(pack(HUB_MODELS))).toBe("written");
    expect(s.models()).toEqual(HUB_MODELS);
  });

  it("writes nothing on a machine with existing wolves (not fresh) when neither side has models:", () => {
    const s = setup("other: 1\n");
    expect(s.sync(pack())).toBe("no-pack-models");
    expect(readFileSync(s.configFile, "utf8")).toBe("other: 1\n");
  });

  it("is not a fresh machine when wolves exist at startup, even with the generate flag on", () => {
    expect(isFreshMachine({ generateWolfYaml: true, wolvesAtStart: 2 })).toBe(false);
    expect(isFreshMachine({ generateWolfYaml: true, wolvesAtStart: 0 })).toBe(true);
    expect(isFreshMachine({ generateWolfYaml: false, wolvesAtStart: 0 })).toBe(false);
  });

  it("skips a config file that is not valid YAML", () => {
    const s = setup("models: [unclosed\n  x: : :\n");
    expect(s.sync(pack(HUB_MODELS))).toBe("unreadable");
    expect(readFileSync(s.configFile, "utf8")).toBe("models: [unclosed\n  x: : :\n");
  });

  it("does not adopt a hand-written block that equals the pack's: a later pack change keeps it", () => {
    const s = setup("models:\n  main: { model: claude-opus-4-5 }\n  smart: { model: claude-sonnet-4-5 }\n  fast: { model: claude-haiku-4-5 }\n");
    expect(s.sync(pack(HUB_MODELS))).toBe("unchanged");
    expect(s.sync(pack({ ...HUB_MODELS, main: { model: "other" } }))).toBe("kept-hand-written");
  });

  it("treats an empty pack models: {} as absent", () => {
    expect(provisionModelTable(pack({}), HUB_MODELS).tiers.main.model).toBe("claude-opus-4-5");
  });

  it("creates the config file when it is missing", () => {
    const s = setup();
    expect(s.sync(pack(HUB_MODELS))).toBe("written");
    expect(s.models()).toEqual(HUB_MODELS);
  });

  it("follows later pack revisions over a block it wrote itself", () => {
    const s = setup();
    s.sync(pack(HUB_MODELS));
    const next = { ...HUB_MODELS, main: { model: "claude-sonnet-4-5" } };
    expect(s.sync(pack(next))).toBe("written");
    expect(s.models()).toEqual(next);
    expect(s.sync(pack(next))).toBe("unchanged");
  });

  it("keeps a block edited by hand and says so", () => {
    const s = setup("models:\n  main: { model: hand-picked }\n");
    expect(s.sync(pack(HUB_MODELS))).toBe("kept-hand-written");
    expect(s.models()).toEqual({ main: { model: "hand-picked" } });
    expect(s.lines.some((l) => l.includes("edited by hand"))).toBe(true);
  });
});

describe("provisionModelTable", () => {
  it("uses the hub pack first, then the machine's models, then the starter tiers; always the api transport", () => {
    expect(provisionModelTable(pack(HUB_MODELS), { main: { model: "claude-haiku-4-5" } }).tiers.main.model).toBe("claude-opus-4-5");
    expect(provisionModelTable(pack(), { ...HUB_MODELS, main: { model: "claude-haiku-4-5" } }).tiers.main.model).toBe("claude-haiku-4-5");
    const starter = provisionModelTable(pack(), undefined);
    expect(starter.transport).toBe("api");
    expect(starter.tiers.main.provider).toBe("anthropic");
  });
});
