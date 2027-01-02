import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPlugins } from "@wolfpack/engine/plugins";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";

const dir = mkdtempSync(join(tmpdir(), "wolfd-limits-"));
const servers: WolfServer[] = [];
const fixture = globalThis as { limitsCalls?: number; limitsFail?: boolean; limitsResetsAt?: string };
const reading = {
  provider: "acme-cloud",
  providerLabel: "Acme Cloud",
  account: "a1b2",
  plan: "Pro",
  status: "ok",
  readAt: "2030-01-01T00:00:00.000Z",
  limits: [{ id: "week", label: "Week", usedPercent: 42, startsAt: null, resetsAt: null }],
};

beforeAll(async () => {
  mkdirSync(join(dir, "acme"));
  writeFileSync(join(dir, "acme", "package.json"), JSON.stringify({ name: "acme", wolfpack: { apiVersion: 1, label: "Acme plug-in", entry: "./index.js" } }));
  writeFileSync(
    join(dir, "acme", "index.js"),
    `export default { apiVersion: 1, limits: async () => {
      globalThis.limitsCalls = (globalThis.limitsCalls ?? 0) + 1;
      if (globalThis.limitsFail) throw new Error("down");
      const r = ${JSON.stringify(reading)};
      r.limits[0].resetsAt = globalThis.limitsResetsAt ?? null;
      return [r];
    } };`,
  );
  await loadPlugins({ enabled: ["acme"], dir, env: {} });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  fixture.limitsCalls = 0;
  fixture.limitsFail = false;
  delete fixture.limitsResetsAt;
});

async function wolf() {
  const s = new WolfServer({ name: "w", env: {}, conversation: new ScriptedEngine({ delayMs: 1, id: "900" }) });
  servers.push(s);
  await s.attach();
  const url = `${await s.listen()}/v1/wolves/w/limits`;
  return async () => (await fetch(url)).json();
}

it("shares one plug-in read between concurrent requests and reuses it for five minutes", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-01-01T00:00:00Z") });
  const get = await wolf();
  expect(await Promise.all([get(), get()])).toEqual([{ readings: [reading] }, { readings: [reading] }]);
  vi.setSystemTime(new Date("2030-01-01T00:04:59Z"));
  await get();
  expect(fixture.limitsCalls).toBe(1);
  vi.setSystemTime(new Date("2030-01-01T00:05:00Z"));
  await get();
  expect(fixture.limitsCalls).toBe(2);
});

it("reports a failed read under the provider and account of the last good one", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-01-01T00:00:00Z") });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const get = await wolf();
  await get();
  fixture.limitsFail = true;
  for (const at of ["2030-01-01T01:00:00.000Z", "2030-01-01T02:00:00.000Z"]) {
    vi.setSystemTime(new Date(at));
    expect(await get()).toEqual({
      readings: [{ provider: "acme-cloud", providerLabel: "Acme Cloud", account: "a1b2", plan: null, status: "unavailable", readAt: at, limits: [] }],
    });
  }
});

it("does not reuse a reading whose reset has passed", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-01-01T00:00:00Z") });
  fixture.limitsResetsAt = "2030-01-01T00:02:00Z";
  const get = await wolf();
  await get();
  vi.setSystemTime(new Date("2030-01-01T00:03:00Z"));
  await get();
  expect(fixture.limitsCalls).toBe(2);
});

it("reuses a read that still reports a passed reset for a minute, but not across the first minute after the reset", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-01-01T00:02:10Z") });
  fixture.limitsResetsAt = "2030-01-01T00:02:00Z";
  const get = await wolf();
  const calls = async (time: string) => {
    vi.setSystemTime(new Date(`2030-01-01T${time}Z`));
    await get();
    return fixture.limitsCalls;
  };
  expect(await calls("00:02:10")).toBe(1);
  expect(await calls("00:02:59")).toBe(1);
  expect(await calls("00:03:00")).toBe(2);
  expect(await calls("00:03:59")).toBe(2);
  expect(await calls("00:04:00")).toBe(3);
});
