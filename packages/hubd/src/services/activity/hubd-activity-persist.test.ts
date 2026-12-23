import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ActivityEvent } from "@wolfpack/protocol";
import { createMemoryBus, type ActivityBus } from "./bus.js";
import { createActivityDeriver } from "./derive.js";
import { createActorPresence } from "./actor-presence.js";
import { createActivityStore } from "./store.js";
import { createHubServer, type HubOptions, type HubServer } from "../../server.js";
import { seedFixture } from "../../testing/fixture.js";
import { OP, registerWolfOnHost, seedTokens } from "../../testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const stored = (dir: string): { id: string; verb: string }[] => {
  const ledger = join(dir, "ledger");
  let names: string[] = [];
  try {
    names = readdirSync(ledger)
      .filter((n) => /^activity-\d{4}-\d{2}\.jsonl$/.test(n))
      .sort();
  } catch {
    /* none yet */
  }
  return names.flatMap((n) =>
    readFileSync(join(ledger, n), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l)),
  );
};
const ev = (id: string, verb: string) => ({ v: 1, id, pack: "", ts: 1_700_000_000_000, ttlMs: 60_000, actor: { kind: "wolf", wolf: "w1" }, verb });
const post = (h: HubServer, headers: Record<string, string>, events: unknown[]) =>
  fetch(h.url + "/v1/activity", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", "Idempotency-Key": "k" },
    body: JSON.stringify({ v: 1, events }),
  });

async function boot(dir: string, extra: Partial<HubOptions> = {}) {
  const h = await createHubServer({ dataDir: dir, ...extra });
  servers.push(h);
  return h;
}
async function fresh(extra: Partial<HubOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-activity-persist-"));
  tmp.push(dir);
  seedFixture(dir);
  seedTokens(dir);
  const h = await boot(dir, extra);
  const w1 = await registerWolfOnHost(h, OP, "w1", "h1");
  return { dir, h, w1 };
}

describe("POST /v1/activity persistence", () => {
  it("stores a persisted verb once when its batch is replayed, also after a hub restart", async () => {
    const { dir, h, w1 } = await fresh();
    expect((await post(h, w1, [ev("e1", "shipped")])).status).toBe(202);
    expect((await post(h, w1, [ev("e1", "shipped")])).status).toBe(202); // outbox retry after a lost ack
    await servers.pop()!.close();
    const h2 = await boot(dir);
    expect((await post(h2, w1, [ev("e1", "shipped"), ev("e2", "bound")])).status).toBe(202);
    expect(stored(dir).map((r) => r.id)).toEqual(["e1", "e2"]);
  });

  it("does not store active/idle flips or KB reads, and drops an unknown verb without losing the batch", async () => {
    const { dir, h, w1 } = await fresh();
    const r = await post(h, w1, [ev("a", "thread-active"), ev("b", "thread-idle"), ev("c", "kb-read"), ev("d", "teleport"), ev("e", "needs-you")]);
    expect(await r.json()).toEqual({ accepted: 4, dropped: 1 });
    expect(stored(dir).map((x) => x.id)).toEqual(["e"]);
  });

  it("keeps the row on disk when fan-out fails right after the append", async () => {
    const real = createMemoryBus();
    const crashing: ActivityBus = {
      subscribe: real.subscribe,
      publish: () => {
        throw new Error("crash before fan-out");
      },
    };
    const { dir, h, w1 } = await fresh({ activityBus: crashing });
    expect((await post(h, w1, [ev("e1", "shipped")])).status).toBe(202);
    expect(stored(dir).map((r) => r.id)).toEqual(["e1"]);
  });
});

describe("hub-derived curator events", () => {
  it("persists curate-start and curate-done", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-activity-curate-"));
    tmp.push(dir);
    const published: ActivityEvent[] = [];
    const bus = createMemoryBus();
    bus.subscribe("p", (e) => published.push(e));
    const store = createActivityStore({ dataDir: dir });
    const d = createActivityDeriver({ bus, presence: createActorPresence(), pack: "p", store });
    d.onSweep({ type: "sweep_progress", from: "alpha", denTopicId: "t1" });
    d.onSweep({ type: "sweep_item", from: "alpha", denTopicId: "t1", outcome: "create" });
    expect(stored(dir).map((r) => r.verb)).toEqual(["curate-start", "curate-done"]);
  });
});

describe("runaway-killed activity", () => {
  it("is persisted with its detail", async () => {
    const { dir, h, w1 } = await fresh();
    const r = await post(h, w1, [{ ...ev("rk1", "runaway-killed"), detail: { count: 30, summary: "Killed 30" } }]);
    expect(r.status).toBe(202);
    expect(stored(dir)).toMatchObject([{ id: "rk1", verb: "runaway-killed", data: { count: 30, summary: "Killed 30" } }]);
  });
});
