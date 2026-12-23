import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "plugins-fresh-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("plug-in loader across module copies", () => {
  it("refuses a built-in engine id when plugins/load is the first import", async () => {
    vi.resetModules();
    mkdirSync(join(dir, "clash"), { recursive: true });
    writeFileSync(join(dir, "clash", "package.json"), JSON.stringify({ wolfpack: { apiVersion: 1, entry: "./index.js", engineProviders: ["anthropic"] } }));
    writeFileSync(join(dir, "clash", "index.js"), "export default { apiVersion: 1, createEngineAdapter: () => ({}) };");
    const { loadPlugins } = await import("./load.js");
    await expect(loadPlugins({ enabled: ["clash"], dir, env: {} })).rejects.toThrow('engine adapter "anthropic" is already registered');
  });

  it("recognises an error thrown through the kit of one module copy in another copy", async () => {
    vi.resetModules();
    const a = await import("./kit.js");
    const ea = await import("../providers/adapters/errors.js");
    vi.resetModules();
    const b = await import("./kit.js");
    const eb = await import("../providers/adapters/errors.js");
    expect(eb.LlmInfraError).not.toBe(ea.LlmInfraError);
    expect(b.pluginKit).toBe(a.pluginKit);
    expect(Object.isFrozen(a.pluginKit) && Object.isFrozen(a.pluginKit.errors)).toBe(true);
    expect(new a.pluginKit.errors.LlmInfraError("down") instanceof eb.LlmInfraError).toBe(true);
    expect(new a.pluginKit.errors.OutputTruncatedError("m", 1, 2) instanceof eb.OutputTruncatedError).toBe(true);
    expect(new Error("x") instanceof eb.LlmInfraError).toBe(false);
  });
});
