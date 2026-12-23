import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { kbBaseDir, kbReadBaseDir, kbWriteBaseDir, type CliConfig } from "./config.js";

const cfg = (extra: Partial<CliConfig> = {}): CliConfig => ({ wolvesRoot: "/w", hosts: {}, ...extra });
const def = path.join("/w", "knowledge", "base");
// Hermetic: no hub kb-mirror under this dir, so the legacy fallback applies.
const NOENV: NodeJS.ProcessEnv = { WORKERD_CONFIG_DIR: "/nonexistent-wp-cfg" };

describe("kbBaseDir override", () => {
  it("falls back to the legacy knowledge/base when no hub mirror exists", () => expect(kbBaseDir(cfg(), NOENV)).toBe(def));
  it("config kbBase overrides", () => expect(kbBaseDir(cfg({ kbBase: "/hub/mirror" }), NOENV)).toBe("/hub/mirror"));
  it("WOLFPACK_KB_BASE beats config", () => expect(kbBaseDir(cfg({ kbBase: "/hub/mirror" }), { WOLFPACK_KB_BASE: "/env/m" })).toBe("/env/m"));
});

describe("kbWriteBaseDir", () => {
  it("ignores WOLFPACK_KB_BASE and config kbBase", () => {
    vi.stubEnv("WOLFPACK_KB_BASE", "/env/m");
    expect(kbWriteBaseDir(cfg({ kbBase: "/hub/mirror" }))).toBe(def);
    expect(kbBaseDir(cfg({ kbBase: "/hub/mirror" }))).toBe("/env/m");
    vi.unstubAllEnvs();
  });
});

describe("loadConfig", () => {
  it("round-trips kbBase", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-home-"));
    const spy = vi.spyOn(os, "homedir").mockReturnValue(home);
    vi.resetModules();
    try {
      const m = await import("./config.js");
      m.saveConfig({ wolvesRoot: "/w", hosts: {}, kbBase: "/hub/mirror" });
      expect(m.loadConfig().kbBase).toBe("/hub/mirror");
    } finally {
      spy.mockRestore();
      vi.resetModules();
    }
  });
});

describe("kbBaseDir / kbReadBaseDir default order", () => {
  const root = { wolvesRoot: "/tmp/wp-legacy-root", hosts: {} } as CliConfig;
  const legacy = "/tmp/wp-legacy-root/knowledge/base";
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const tmp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "wp-kbdef-"));
    dirs.push(d);
    return d;
  };

  it("legacy when no mirror, an empty mirror is ignored, a mirror with domains/ wins", () => {
    const dir = tmp();
    const env = { WORKERD_CONFIG_DIR: dir } as NodeJS.ProcessEnv;
    expect(kbBaseDir(root, env)).toBe(legacy);
    fs.mkdirSync(path.join(dir, "kb-mirror"));
    expect(kbBaseDir(root, env)).toBe(legacy);
    fs.mkdirSync(path.join(dir, "kb-mirror", "domains"));
    expect(kbBaseDir(root, env)).toBe(path.join(dir, "kb-mirror"));
  });

  it("kbBaseDir (writers) ignores a plain KB_BASE; kbReadBaseDir honours it after explicit settings", () => {
    const env = { WORKERD_CONFIG_DIR: "/nonexistent-wp-cfg", KB_BASE: "/from/env" } as NodeJS.ProcessEnv;
    expect(kbBaseDir(root, env)).toBe(legacy);
    expect(kbReadBaseDir(root, env)).toBe("/from/env");
    expect(kbReadBaseDir({ ...root, kbBase: "/cfg" }, env)).toBe("/cfg");
    expect(kbReadBaseDir(root, { ...env, WOLFPACK_KB_BASE: "/wp" })).toBe("/wp");
    expect(kbReadBaseDir({ ...root, kbBase: "/cfg" }, { ...env, WOLFPACK_KB_BASE: "/wp" })).toBe("/wp");
  });
});
