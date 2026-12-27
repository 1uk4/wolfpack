/** The curator loads the Claude Agent SDK early (after start, deferred) so the first sweep tick does not block the hub's event loop on it. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveModelTable, writeModelTable } from "@wolfpack/engine";
import { createCurator, loadCuratorPlugins, type Curator, type CuratorOptions } from "./curator.js";

const tmp: string[] = [];
const curators: Curator[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  vi.useRealTimers();
  while (curators.length) await curators.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

function make(options: CuratorOptions): Curator {
  const dir = mkdtempSync(join(tmpdir(), "curator-warm-"));
  tmp.push(dir);
  const roots = { opsRoot: dir, kbBase: join(dir, "kb"), kbRoot: join(dir, "kb") } as any;
  const inboxRoot = join(dir, "contributions");
  mkdirSync(inboxRoot, { recursive: true });
  const c = createCurator({
    dataDir: dir,
    roots,
    inboxRoot,
    receiptsRoot: join(dir, "receipts"),
    commit: async () => ({}) as any,
    exclusive: async (fn) => fn(),
    emit: () => {},
    options: { pollMs: 600_000, createEngine: undefined, ...options },
  });
  curators.push(c);
  return c;
}

describe("curator SDK warm-up", () => {
  it("calls the warm-up once, after the delay, when the curator starts", async () => {
    let warmed = 0;
    make({
      enabled: true,
      warmSdk: async () => {
        warmed++;
      },
    }).start();
    expect(warmed).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(warmed).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warmed).toBe(1);
  });

  it("does not warm when the curator is disabled or closed before the delay", async () => {
    let warmed = 0;
    const warmSdk = async () => {
      warmed++;
    };
    make({ enabled: false, warmSdk }).start();
    const c = make({ enabled: true, warmSdk });
    c.start();
    await c.close();
    await vi.advanceTimersByTimeAsync(5000);
    expect(warmed).toBe(0);
  });

  it("logs a failed warm-up and keeps the curator running", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = make({
      enabled: true,
      warmSdk: async () => {
        throw new Error("no sdk here");
      },
    });
    c.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("[curator] sdk warm-up failed: no sdk here"));
    expect(c.status().enabled).toBe(true);
    warn.mockRestore();
  });
});

describe("curator plug-ins", () => {
  it("loads the plug-ins it is configured with and warms the plug-in that serves the smart tier", async () => {
    const dir = mkdtempSync(join(tmpdir(), "curator-plugin-"));
    tmp.push(dir);
    const env = { WOLFPACK_PLUGINS_DIR: fileURLToPath(new URL("../../../../engine/src/plugins/__fixtures__", import.meta.url)) };
    const options: CuratorOptions = { enabled: true, plugins: ["test-plugin"] };
    expect(await loadCuratorPlugins(options, env)).toEqual(["test-plugin"]);
    const modelsFile = join(dir, "models.json");
    const tier = { provider: "fixture-engine" };
    writeModelTable(
      modelsFile,
      resolveModelTable({
        pack: { transport: { local: "api" }, main: { model: "a" }, smart: { model: "b", ...tier }, fast: { model: "c", ...tier } },
        location: "local",
      } as any),
    );
    make({ ...options, modelsFile }).start();
    await vi.advanceTimersByTimeAsync(2000);
    expect((globalThis as any).__fixtureWarmed).toBe(1);
  });
});
