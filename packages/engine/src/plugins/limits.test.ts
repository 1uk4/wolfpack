import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadPlugins, readPluginLimits } from "./index.js";

const dir = mkdtempSync(join(tmpdir(), "plugin-limits-test-"));
const NOW = "2030-01-01T00:00:00.000Z";

const reading = {
  provider: "acme",
  providerLabel: "Acme",
  account: "a1b2",
  plan: "Pro",
  status: "ok",
  readAt: "2029-12-31T23:59:00.000Z",
  limits: [{ id: "week", label: "Week", usedPercent: 42, startsAt: null, resetsAt: "2030-01-05T00:00:00.000Z" }],
};
const declared = { provider: "acme-cloud", providerLabel: "Acme Cloud" };
const failed = (id: string, as = { provider: id, providerLabel: `Label ${id}` }) => ({ ...as, plan: null, status: "unavailable", readAt: NOW, limits: [] });

const fixtures: Record<string, string> = {
  good: `limits: async (ctx) => [{ ...${JSON.stringify(reading)}, plan: ctx.env.FIXTURE_PLAN + (ctx.env.OTHER ?? "") }],`,
  none: "",
  throws: `limitsProvider: { provider: "acme-cloud", providerLabel: "Acme Cloud" }, limits: () => { throw new Error("secret-detail for someone@example.com"); },`,
  hangs: `limits: () => new Promise((resolve, reject) => (globalThis.hangs ??= []).push({ resolve, reject })),`,
  percent: `limits: async () => [${JSON.stringify({ ...reading, limits: [{ ...reading.limits[0], usedPercent: 140 }] })}],`,
  email: `limits: async () => [${JSON.stringify({ ...reading, account: "someone@example.com" })}],`,
};

beforeAll(async () => {
  for (const [id, hook] of Object.entries(fixtures)) {
    mkdirSync(join(dir, id), { recursive: true });
    const wolfpack = { apiVersion: 1, label: `Label ${id}`, entry: "./index.js", requiredEnv: ["FIXTURE_PLAN"] };
    writeFileSync(join(dir, id, "package.json"), JSON.stringify({ name: id, wolfpack }));
    writeFileSync(join(dir, id, "index.js"), `export default { apiVersion: 1, ${hook} };`);
  }
  await loadPlugins({ enabled: Object.keys(fixtures), dir, env: { FIXTURE_PLAN: "Pro", OTHER: "leaked" } });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Hang = { resolve: (v: unknown) => void; reject: (e: Error) => void };
const hangs = () => (globalThis as { hangs?: Hang[] }).hangs ?? [];

async function read() {
  vi.useFakeTimers({ now: new Date(NOW) });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  let done = false;
  const pending = readPluginLimits()
    .then((all) => all.flatMap((p) => p.readings))
    .finally(() => (done = true));
  await vi.advanceTimersByTimeAsync(19_999);
  const early = done;
  await vi.advanceTimersByTimeAsync(1);
  expect({ early, done }).toEqual({ early: false, done: true });
  const out = await pending;
  return { out, logged: warn.mock.calls.flat().join("\n"), of: (id: string) => out.filter((r) => r.provider === id) };
}

describe("readPluginLimits", () => {
  it("returns a hook's readings beside failing plug-ins, handing it only its declared env", async () => {
    expect((await read()).of("acme")).toEqual([reading]);
  });

  it("names the plug-in each result came from", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const pending = readPluginLimits();
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await pending).map((p) => p.plugin)).toEqual(["good", "throws", "hangs", "percent", "email"]);
  });

  it("does not call a hook again while its previous call is still running", async () => {
    await read();
    await read();
    expect(hangs()).toHaveLength(1);
  });

  it("adds nothing for a plug-in without the hook", async () => {
    expect((await read()).out.map((r) => r.provider)).toEqual(["acme", "acme-cloud", "hangs", "percent", "email"]);
  });

  it("reports a failed reading under the provider the plug-in declared", async () => {
    expect((await read()).of("acme-cloud")).toEqual([failed("throws", declared)]);
  });

  it("refuses a plug-in whose declared provider is not an id and a label", async () => {
    mkdirSync(join(dir, "undeclared"), { recursive: true });
    writeFileSync(join(dir, "undeclared", "package.json"), JSON.stringify({ name: "undeclared", wolfpack: { apiVersion: 1, entry: "./index.js" } }));
    writeFileSync(join(dir, "undeclared", "index.js"), `export default { apiVersion: 1, limitsProvider: { provider: "" }, limits: async () => [] };`);
    await expect(loadPlugins({ enabled: ["undeclared"], dir, env: {} })).rejects.toThrow("limitsProvider");
  });

  it("reports a throwing hook as unavailable and keeps its message out of the log", async () => {
    const { of, logged } = await read();
    expect(logged).toContain("throws");
    expect(logged).not.toMatch(/secret-detail|@/);
  });

  it("reports a hook still running after 20 s as unavailable, and ignores its late failure", async () => {
    expect((await read()).of("hangs")).toEqual([{ ...failed("hangs"), readAt: "2030-01-01T00:00:20.000Z" }]);
    hangs().at(-1)!.reject(new Error("late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports invalid data, including an email as account, as unavailable without logging it", async () => {
    const { of, logged } = await read();
    expect([...of("percent"), ...of("email")]).toEqual([failed("percent"), failed("email")]);
    expect(logged).not.toContain("@");
  });

  it("calls a hook again 5 minutes after a call that never settled, and the old call's late answer changes nothing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.useFakeTimers({ now: new Date("2031-01-01T00:00:00.000Z") });
    const readAt = async (ms: number) => {
      vi.setSystemTime(Date.parse("2031-01-01T00:00:00.000Z") + ms);
      const pending = readPluginLimits();
      await vi.advanceTimersByTimeAsync(20_000);
      await pending;
      return hangs().length;
    };
    const first = await readAt(0);
    const old = hangs().at(-1)!;
    expect(await readAt(5 * 60_000 - 1)).toBe(first);
    expect(await readAt(5 * 60_000)).toBe(first + 1);
    old.resolve([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(await readAt(6 * 60_000)).toBe(first + 1);
  });
});
