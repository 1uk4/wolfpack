import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPlugins } from "@wolfpack/engine/plugins";
import { createUsagePoster } from "@wolfpack/usage";
import { createLimitsPoster, wolfLimitsSource, wolfUsageSource } from "@wolfpack/workerd";
import { afterEach, expect, it } from "vitest";
import { WolfServer } from "@wolfpack/wolfd/wolfd";
import { ScriptedEngine } from "../../wolfd/dist/wolfd/testing/scripted-engine.js";

const dir = mkdtempSync(join(tmpdir(), "collect-"));
let wolf: WolfServer | undefined;
afterEach(async () => {
  await wolf?.close();
  rmSync(dir, { recursive: true, force: true });
});

const reading = {
  provider: "acme",
  providerLabel: "Acme",
  plan: "Pro",
  status: "ok",
  readAt: "2026-12-01T00:00:00.000Z",
  limits: [{ id: "week", label: "Week", usedPercent: 42, startsAt: null, resetsAt: null }],
};

it("posts a wolf's own usage and its plug-in's limits to the hub", async () => {
  mkdirSync(join(dir, "plugins", "acme"), { recursive: true });
  writeFileSync(join(dir, "plugins", "acme", "package.json"), JSON.stringify({ name: "acme", wolfpack: { apiVersion: 1, label: "Acme", entry: "./index.js" } }));
  writeFileSync(join(dir, "plugins", "acme", "index.js"), `export default { apiVersion: 1, limits: async () => [${JSON.stringify(reading)}] };`);
  await loadPlugins({ enabled: ["acme"], dir: join(dir, "plugins"), env: {} });

  const ledger = join(dir, "wolf-ledger");
  mkdirSync(ledger);
  const call = { id: "1", ts: "2026-12-01T10:00:00Z", wolf: "w", source: "engine", use: "main", provider: "acme", billing: "api", model: "m1" };
  writeFileSync(join(ledger, "2026-12.jsonl"), `${JSON.stringify({ ...call, input: 100, output: 50, cacheRead: 0, cacheWrite: 0, costUsd: 0.5, costSource: "reported" })}\n`);
  mkdirSync(join(dir, "w"));
  const conversation = new ScriptedEngine({ delayMs: 1, id: "900" });
  wolf = new WolfServer({ name: "w", env: {}, conversation, usageLedger: { dir: ledger } });
  await wolf.attach();
  const socket = await wolf.listenSocket(join(dir, "w.sock"));
  const wolves = { configs: () => [{ identity: { name: "w" } }], upstream: () => socket };

  const usage: unknown[] = [];
  let limitsPosted!: (body: unknown) => void;
  const limits = new Promise((r) => (limitsPosted = r));
  const limitsPoster = createLimitsPoster({
    machine: "alpha",
    wolves: wolfLimitsSource(wolves),
    postLimits: async (body) => limitsPosted(body),
    enabled: async () => true,
    stateFile: join(dir, "limits-posted"),
    log: () => {},
  });
  const poster = createUsagePoster({
    ledgerDir: join(dir, "machine-ledger"),
    machine: "alpha",
    client: { usage: { record: async (a) => void usage.push(a.body) } },
    wolves: wolfUsageSource(wolves, "alpha"),
    stateFile: join(dir, "usage-posted.json"),
    log: () => {},
    onTick: () => limitsPoster.tick(),
  });
  await poster.tick();

  expect(usage).toMatchObject([{ machine: "alpha", day: "2026-12-01", rows: [{ wolf: "w", calls: 1, input: 100, apiUsd: 0.5 }] }]);
  expect(await limits).toEqual({ machine: "alpha", readings: [reading] });
});
