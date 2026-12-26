/** Outbox -> real hub -> conflict card -> owner decides -> a later flush settles the held item (work-wolfpack-QH2OaKS). */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer, createTokenStore, type HubServer } from "@wolfpack/hubd";
import { Outbox, flushOutbox, httpOutboxSender } from "./outbox.js";
import { packSeeder } from "../../../hubd/src/testing/pack-seed.js";

const temps: string[] = [];
const hubs: HubServer[] = [];
afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

async function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "outbox-conflict-hub-"));
  const outDir = mkdtempSync(join(tmpdir(), "outbox-conflict-box-"));
  temps.push(dataDir, outDir);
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
    (await (await call(op.token, "POST", "/v1/work", { kind: "feature", domain: "personal", title: "F", assignee: "wa", body: "x" })).json()) as { id: string }
  ).id;
  const stale = ((await (await call(op.token, "GET", `/v1/work/${id}`)).json()) as { etag: string }).etag;
  await call(op.token, "PATCH", `/v1/work/${id}`, { note: "theirs-note" });
  const outbox = new Outbox(outDir);
  outbox.enqueue({ type: "work", wolf: "wa", method: "PATCH", path: `/v1/work/${id}`, body: { note: "mine-note" }, ifMatch: stale }, "w1");
  const send = httpOutboxSender({ hubUrl: hub.url, token: worker });
  const item = async () => await (await call(op.token, "GET", `/v1/work/${id}`)).text(); // a note is a Record line now (F7-4): read the whole record
  const pending = async () =>
    ((await (await call(op.token, "GET", "/v1/work/requests?status=pending")).json()) as { requests: Array<{ id: string; kind: string }> }).requests;
  return { call, op: op.token, outbox, send, outDir, item, pending };
}

describe("outbox replay against a real hub", () => {
  it("a stale replay of a contract-shaped item is held with one card; approving it lets the next flush clear the held item, applied once", async () => {
    const r = await rig();
    let t = Date.now();
    await flushOutbox(r.outbox, r.send, { now: () => t });
    expect(readdirSync(join(r.outDir, "conflicts"))).toHaveLength(1);
    const cards = await r.pending();
    expect(cards).toHaveLength(1);
    expect(cards[0]!.kind).toBe("conflict");
    expect(await r.item()).not.toContain("mine-note");

    t += 2_000; // still pending: held, no second card
    await flushOutbox(r.outbox, r.send, { now: () => t });
    expect(await r.pending()).toHaveLength(1);

    expect((await r.call(r.op, "POST", `/v1/work/requests/${cards[0]!.id}/approve`)).status).toBe(200);
    t += 600_000;
    const done = await flushOutbox(r.outbox, r.send, { now: () => t });
    expect(done.heldResolved).toBe(1);
    expect(readdirSync(join(r.outDir, "conflicts"))).toEqual([]);
    expect((await r.item()).split("mine-note").length - 1).toBe(1);
  });

  it("rejecting the card moves the held item to rejected/ and the item stays theirs", async () => {
    const r = await rig();
    let t = Date.now();
    await flushOutbox(r.outbox, r.send, { now: () => t });
    const [card] = await r.pending();
    await r.call(r.op, "POST", `/v1/work/requests/${card!.id}/reject`);
    t += 600_000;
    await flushOutbox(r.outbox, r.send, { now: () => t });
    expect(readdirSync(join(r.outDir, "conflicts"))).toEqual([]);
    expect(readdirSync(join(r.outDir, "rejected"))).toHaveLength(1);
    expect(await r.item()).not.toContain("mine-note");
  });
});
