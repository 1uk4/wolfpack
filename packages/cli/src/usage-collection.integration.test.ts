import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createV1Client } from "@wolfpack/client";
import { loadPlugins } from "@wolfpack/engine/plugins";
import { createHubServer, createTokenStore } from "@wolfpack/hubd";
import { createUsagePoster } from "@wolfpack/usage";
import { createLimitsPoster, wolfLimitsSource, wolfUsageSource } from "@wolfpack/workerd";
import { afterEach, expect, it } from "vitest";
import { WolfServer } from "@wolfpack/wolfd/wolfd";
import { ScriptedEngine } from "../../wolfd/dist/wolfd/testing/scripted-engine.js";

const dir = mkdtempSync(join(tmpdir(), "collect-"));
let wolf: WolfServer | undefined;
let hub: Awaited<ReturnType<typeof createHubServer>> | undefined;
afterEach(async () => {
  await wolf?.close();
  await hub?.close();
  rmSync(dir, { recursive: true, force: true });
});

const reading = {
  provider: "acme",
  providerLabel: "Acme",
  plan: "Pro",
  status: "ok",
  readAt: new Date().toISOString(),
  limits: [{ id: "week", label: "Week", usedPercent: 42, startsAt: null, resetsAt: null }],
};

it("posts a wolf's own usage and its plug-in's limits to the hub", async () => {
  mkdirSync(join(dir, "plugins", "acme"), { recursive: true });
  writeFileSync(
    join(dir, "plugins", "acme", "package.json"),
    JSON.stringify({ name: "acme", wolfpack: { apiVersion: 1, label: "Acme", entry: "./index.js" } }),
  );
  writeFileSync(join(dir, "plugins", "acme", "index.js"), `export default { apiVersion: 1, limits: async () => [${JSON.stringify(reading)}] };`);
  await loadPlugins({ enabled: ["acme"], dir: join(dir, "plugins"), env: {} });

  const ledger = join(dir, "wolf-ledger");
  mkdirSync(ledger);
  const call = { id: "1", ts: "2026-12-01T10:00:00Z", wolf: "w", source: "engine", use: "main", provider: "acme", billing: "api", model: "m1" };
  writeFileSync(
    join(ledger, "2026-12.jsonl"),
    `${JSON.stringify({ ...call, input: 100, output: 50, cacheRead: 0, cacheWrite: 0, costUsd: 0.5, costSource: "reported" })}\n`,
  );
  mkdirSync(join(dir, "w"));
  const conversation = new ScriptedEngine({ delayMs: 1, id: "900" });
  wolf = new WolfServer({ name: "w", env: {}, conversation, usageLedger: { dir: ledger } });
  await wolf.attach();
  const socket = await wolf.listenSocket(join(dir, "w.sock"));
  const wolves = { configs: () => [{ identity: { name: "w" } }], upstream: () => socket };

  hub = await createHubServer({ dataDir: join(dir, "hub"), port: 0, curator: { enabled: false } });
  const tokens = createTokenStore(join(dir, "hub"));
  const owner = tokens.redeem(tokens.mintPairingCode({ kind: "console" }).code, "owner", "console");
  tokens.setOwner(owner.tokenId, true);
  const machine = tokens.redeem(tokens.mintPairingCode({ scope: "machine:alpha" }).code, "alpha");
  const client = createV1Client({ baseUrl: hub.url, token: machine.token });

  let limitsDone!: Promise<void>;
  const limitsPoster = createLimitsPoster({
    machine: "alpha",
    wolves: wolfLimitsSource(wolves),
    postLimits: (body) => client.usage.recordLimits({ body }),
    enabled: async () => true,
    stateFile: join(dir, "limits-posted"),
    log: () => {},
  });
  const poster = createUsagePoster({
    ledgerDir: join(dir, "machine-ledger"),
    machine: "alpha",
    client,
    wolves: wolfUsageSource(wolves, "alpha"),
    stateFile: join(dir, "usage-posted.json"),
    log: () => {},
    onTick: () => (limitsDone = limitsPoster.tick()),
  });
  await poster.tick();
  await limitsDone;

  const read = createV1Client({ baseUrl: hub.url, token: owner.token });
  expect((await read.usage.list()).items).toMatchObject([{ machine: "alpha", day: "2026-12-01", wolf: "w", calls: 1, input: 100, apiUsd: 0.5 }]);
  expect((await read.usage.limits()).entries).toMatchObject([{ provider: "acme", plan: "Pro", status: "ok", limits: [{ id: "week", usedPercent: 42 }] }]);
});
