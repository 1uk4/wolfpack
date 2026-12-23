// wolfpack-test: no-cache
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, it } from "vitest";
import { z } from "zod";
import { createAdapter, warmFor } from "../providers/adapters/index.js";
import { PROVIDER_FACTORIES } from "../providers/index.js";
import { loadModelTable } from "../models/tiers.js";
import { loadWolfPlugins } from "./index.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__");
const home = mkdtempSync(join(tmpdir(), "plugin-e2e-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

it("a wolf's plugins: entry makes its providers valid tiers, and an engine step runs on the plug-in", async () => {
  writeFileSync(
    join(home, "wolf.yaml"),
    "name: w\nplugins: [test-plugin]\nmodels:\n  main: { provider: fixture-main, model: m1 }\n  smart: { provider: fixture-engine, model: m2 }\n  fast: { provider: fixture-engine, model: m3 }\n",
  );
  writeFileSync(
    join(home, "pack.yaml"),
    "models:\n  transport: { local: api }\n  main: { model: p1 }\n  smart: { model: p2 }\n  fast: { model: p3 }\n",
  );
  const env = { WOLF_DEN: join(home, "den"), WOLFPACK_PLUGINS_DIR: fixtures };
  expect(await loadWolfPlugins({ env })).toEqual(["test-plugin"]);

  const { table } = loadModelTable({ env, wolfYaml: join(home, "wolf.yaml"), packConfigFile: join(home, "pack.yaml") });
  expect(table.tiers.main.piModel).toBe("fixture-main/m1");
  expect(table.tiers.smart.provider).toBe("fixture-engine");
  expect(PROVIDER_FACTORIES["fixture-main"]).toBeTypeOf("function");

  const adapter = createAdapter({ provider: table.tiers.smart.provider } as any);
  const out = await adapter.extract(z.object({ answer: z.string() }), { system: "s", prompt: "p", model: table.tiers.smart.model });
  expect(out.data).toEqual({ answer: "from-plugin" });

  await warmFor("fixture-engine")!();
  expect((globalThis as any).__fixtureWarmed).toBe(1);
});
