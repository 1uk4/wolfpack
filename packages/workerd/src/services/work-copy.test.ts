/** The local work copy: workerd mirrors what the hub lets this machine read; a stale write replays into the hub's conflict card. */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer, createTokenStore, type HubServer } from "@wolfpack/hubd";
import { Outbox, flushOutbox, httpOutboxSender } from "./outbox.js";
import { readWorkCopy, syncWorkCopy } from "@wolfpack/work/node";
import { packSeeder } from "../../../hubd/src/testing/pack-seed.js";

const temps: string[] = [];
const hubs: HubServer[] = [];
afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

async function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "wcopy-hub-"));
  const copyDir = mkdtempSync(join(tmpdir(), "wcopy-copy-"));
  const outDir = mkdtempSync(join(tmpdir(), "wcopy-box-"));
  temps.push(dataDir, copyDir, outDir);
  const hub = await createHubServer({ dataDir, port: 0, kbPollMs: 0, kbSettleMs: -1 });
  hubs.push(hub);
  const store = createTokenStore(dataDir);
  const op = store.redeem(store.mintPairingCode({ kind: "console" }).code, "op", "console");
  store.setOwner(op.tokenId, true);
  const worker = store.redeem(store.mintPairingCode({ kind: "worker", hostId: "ha" }).code, "w", "worker", "ha").token;
  const call = (token: string, method: string, path: string, body?: unknown) =>
    fetch(hub.url + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "X-Wolf": "wa", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  const seed = packSeeder(hub.url, { Authorization: `Bearer ${op.token}` });
  await seed.must(seed.workspace("personal"), "workspace personal");
  await seed.must(seed.machine("ha"), "machine ha");
  await seed.must(seed.wolf("wa", { host: "ha", domains: ["personal"] }), "wolf wa");
  const id = (
    (await (await call(op.token, "POST", "/v1/work", { kind: "feature", domain: "personal", title: "Alpha", assignee: "wa", body: "x" })).json()) as {
      id: string;
    }
  ).id;
  return { hub, call, op: op.token, worker, copyDir, outDir, id };
}

describe("local work copy", () => {
  it("mirrors readable items with a sync time and skips items the hub says are unchanged", async () => {
    const r = await rig();
    const sync = (now: number) => syncWorkCopy({ hubUrl: r.hub.url, token: r.worker, wolf: "wa", dir: r.copyDir, now: () => now });
    expect(await sync(1_000)).toMatchObject({ fetched: 1, unchanged: 0 });
    const copy = readWorkCopy(r.copyDir)!;
    expect(copy.syncedAt).toBe(1_000);
    expect(copy.entries.map((e) => e.item.title)).toEqual(["Alpha"]);

    expect(await sync(2_000)).toMatchObject({ fetched: 0, unchanged: 1 });
    expect(readWorkCopy(r.copyDir)!.syncedAt).toBe(2_000);

    await r.call(r.op, "PATCH", `/v1/work/${r.id}`, { note: "n" });
    expect(await sync(3_000)).toMatchObject({ fetched: 1, unchanged: 0 });
  });

  it("keeps the old copy and its time when the hub cannot be reached", async () => {
    const r = await rig();
    await syncWorkCopy({ hubUrl: r.hub.url, token: r.worker, wolf: "wa", dir: r.copyDir, now: () => 1_000 });
    await expect(syncWorkCopy({ hubUrl: "http://127.0.0.1:1", token: r.worker, wolf: "wa", dir: r.copyDir, now: () => 9_000 })).rejects.toThrow();
    const copy = readWorkCopy(r.copyDir)!;
    expect(copy.syncedAt).toBe(1_000);
    expect(copy.entries).toHaveLength(1);
    expect(readdirSync(r.copyDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("a 5xx listing one workspace skips it with a warning and keeps every copy, the others still sync", async () => {
    const r = await rig();
    const seed = packSeeder(r.hub.url, { Authorization: `Bearer ${r.op}` });
    await seed.must(seed.workspace("acme"), "workspace acme");
    await seed.must(seed.wolf("wb", { host: "ha", domains: ["acme"] }), "wolf wb");
    const other = (
      (await (await r.call(r.op, "POST", "/v1/work", { kind: "feature", domain: "acme", title: "Beta", assignee: "wb", body: "x" })).json()) as { id: string }
    ).id;
    const base = { hubUrl: r.hub.url, token: r.worker, wolf: "wa", dir: r.copyDir };
    expect(await syncWorkCopy({ ...base, now: () => 1_000 })).toMatchObject({ fetched: 2 });
    await r.call(r.op, "PATCH", `/v1/work/${other}`, { note: "n" });
    const warnings: string[] = [];
    const flaky: typeof fetch = async (url, init) =>
      String(url).includes("/v1/work?domain=personal") ? new Response("boom", { status: 503 }) : fetch(url, init);
    const res = await syncWorkCopy({ ...base, now: () => 2_000, fetch: flaky, log: (m) => warnings.push(m) });
    expect(res).toMatchObject({ fetched: 1, removed: 0, skipped: ["personal"] });
    expect(warnings[0]).toContain("personal");
    expect(
      readWorkCopy(r.copyDir)!
        .entries.map((e) => e.item.title)
        .sort(),
    ).toEqual(["Alpha", "Beta"]);
  });

  it("a write queued against the copy's etag, replayed after the item moved on, raises the hub's conflict card and overwrites nothing", async () => {
    const r = await rig();
    await syncWorkCopy({ hubUrl: r.hub.url, token: r.worker, wolf: "wa", dir: r.copyDir, now: () => 1_000 });
    const etag = readWorkCopy(r.copyDir)!.entries[0]!.etag;
    await r.call(r.op, "PATCH", `/v1/work/${r.id}`, { note: "theirs-note" });
    const outbox = new Outbox(r.outDir);
    outbox.enqueue({ type: "work", wolf: "wa", method: "PATCH", path: `/v1/work/${r.id}`, body: { note: "mine-note" }, ifMatch: etag }, "w1");
    await flushOutbox(outbox, httpOutboxSender({ hubUrl: r.hub.url, token: r.worker }), { now: () => 5_000 });
    const cards = ((await (await r.call(r.op, "GET", "/v1/work/requests?status=pending")).json()) as { requests: Array<{ kind: string }> }).requests;
    expect(cards.map((c) => c.kind)).toEqual(["conflict"]);
    const item = JSON.stringify(await (await r.call(r.op, "GET", `/v1/work/${r.id}`)).json());
    expect(item).toContain("theirs-note");
    expect(item).not.toContain("mine-note");
  });
});
