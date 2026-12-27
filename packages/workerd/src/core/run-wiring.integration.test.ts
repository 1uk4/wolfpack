/**
 * runWorkerd wiring (work-wolfpack-o2W5Ebq): with every optional switch on, workerd starts and shutdown() leaves no interval running;
 * in link-only mode nothing is supervised and neither the pack runtime nor the activity feed starts. Real in-process hub, temp dirs.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHubServer, createTokenStore, type HubServer } from "@wolfpack/hubd";
import { runWorkerd } from "./run.js";
import { FAKE_COMMAND, makeWolves, until } from "../testing/helpers.js";

const temps: string[] = [];
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (closers.length) await closers.pop()!();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  temps.push(d);
  return d;
};

async function hubAndToken() {
  const dataDir = tmp("wiring-hub-");
  const hub: HubServer = await createHubServer({ dataDir, port: 0, kbPollMs: 0, kbSettleMs: -1 });
  closers.push(() => hub.close());
  const store = createTokenStore(dataDir);
  const token = store.redeem(store.mintPairingCode({ kind: "worker", hostId: "howler" }).code, "w", "worker", "howler").token;
  return { hub, token };
}

const laneEvent = { v: 1, id: "ev-1", pack: "", ts: 1_700_000_000_000, ttlMs: 60_000, actor: { kind: "wolf", wolf: "alpha" }, verb: "shipped" };
function dirs() {
  const base = tmp("wiring-");
  const lane = join(base, "ops", "activity", "alpha");
  mkdirSync(lane, { recursive: true });
  writeFileSync(join(lane, "ev-1.json"), JSON.stringify(laneEvent));
  return { base, lane };
}
const common = (base: string) => ({
  port: 0,
  linkOptions: { baseMs: 20, capMs: 200, rand: () => 0.5 },
  configDir: join(base, "config"),
  kbMirrorDir: join(base, "mirror"),
  kbOps: join(base, "ops"),
  outboxDir: join(base, "outbox"),
  kbSync: { baseMs: 20, capMs: 200, pollMs: 0 },
  wake: { intervalMs: 3_600_000, netPollMs: 3_600_000 },
  feed: false,
  feedIntervalMs: 30,
  log: () => {},
});
/** Records every URL fetched while the test runs; calls go through. */
function spyFetch(): string[] {
  const urls: string[] = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    urls.push(String(input instanceof Request ? input.url : input));
    return real(input, init);
  }) as typeof fetch);
  return urls;
}

describe("runWorkerd wiring", () => {
  it("with every switch on it starts the pack runtime and the activity feed, and shutdown clears every interval it created", async () => {
    const { hub, token } = await hubAndToken();
    const { base, lane } = dirs();
    const urls = spyFetch();
    const made = new Set<unknown>();
    const cleared = new Set<unknown>();
    const realSet = globalThis.setInterval;
    const realClear = globalThis.clearInterval;
    vi.spyOn(globalThis, "setInterval").mockImplementation(((...a: Parameters<typeof setInterval>) => {
      const h = realSet(...a);
      made.add(h);
      return h;
    }) as typeof setInterval);
    vi.spyOn(globalThis, "clearInterval").mockImplementation(((h: Parameters<typeof clearInterval>[0]) => {
      cleared.add(h);
      return realClear(h);
    }) as typeof clearInterval);

    const { root } = makeWolves("alpha");
    const w = await runWorkerd({
      ...common(base),
      wolvesDir: root,
      command: FAKE_COMMAND,
      hub: { hubUrl: hub.url, token, hostId: "howler" },
      generateWolfYaml: true,
      workCopy: { enabled: true, everyMs: 50 },
      activityFeed: true,
      presenceEveryMs: 50,
      env: {},
    });
    await until(() => readdirSync(lane).length === 0, 8000, "the activity lane to be fed into the outbox");
    expect(urls.some((u) => u.endsWith("/v1/pack"))).toBe(true); // the pack runtime is running
    await w.close();
    const left = [...made].filter((h) => !cleared.has(h));
    expect(left).toEqual([]);
  });

  it("link-only supervises nothing and starts neither the pack runtime nor the activity feed, even with the switches on", async () => {
    const { hub, token } = await hubAndToken();
    const { base, lane } = dirs();
    const urls = spyFetch();
    const w = await runWorkerd({
      ...common(base),
      wolvesDir: makeWolves("alpha").root,
      linkOnly: true,
      announce: ["alpha"],
      hub: { hubUrl: hub.url, token, hostId: "howler" },
      generateWolfYaml: true,
      activityFeed: true,
      presenceEveryMs: 50,
      env: { WORKERD_ACTIVITY_FEED: "1" },
    });
    closers.push(() => w.close());
    await new Promise((r) => setTimeout(r, 400)); // several feed intervals
    expect(w.supervisor.wolves()).toEqual([]);
    expect(urls.filter((u) => u.endsWith("/v1/pack"))).toEqual([]);
    expect(readdirSync(lane)).toEqual(["ev-1.json"]); // the feed never scanned the lane
  });
});
