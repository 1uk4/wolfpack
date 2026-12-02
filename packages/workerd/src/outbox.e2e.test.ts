/** End to end: machine outbox -> real in-process hub, across a hub outage, a lost ack, a hub restart and a stale If-Match (work-wolfpack-4lfwT79). */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer, createTokenStore, type HubServer } from "@wolfpack/hubd";
import { Outbox, flushOutbox, httpOutboxSender, type OutboxItem } from "./outbox.js";

const temps: string[] = [];
const hubs: HubServer[] = [];
afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const line = (text: string) => ({ at: "2026-11-09T14:05:00.000Z", src: "wa", kind: "decision", text, ids: ["r1"] });

async function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "outbox-e2e-hub-"));
  const outDir = mkdtempSync(join(tmpdir(), "outbox-e2e-box-"));
  temps.push(dataDir, outDir);
  let hub: HubServer | undefined = await createHubServer({ dataDir, port: 0, kbPollMs: 0, kbSettleMs: -1 });
  hubs.push(hub);
  const url = hub.url;
  const port = Number(new URL(url).port);
  const store = createTokenStore(dataDir);
  const op = store.redeem(store.mintPairingCode({ kind: "console" }).code, "op", "console");
  store.setOwner(op.tokenId, true);
  const worker = store.redeem(store.mintPairingCode({ kind: "worker", hostId: "ha" }).code, "w", "worker", "ha").token;
  const call = (token: string, method: string, path: string, body?: unknown) =>
    fetch(url + path, { method, headers: { Authorization: `Bearer ${token}`, "X-Wolf": "wa", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  for (const [p, b] of [["/v1/registry/domains", { name: "personal" }], ["/v1/registry/hosts", { name: "ha" }], ["/v1/registry/wolves", { name: "wa", host: "ha", domains: ["personal"] }]] as const) await call(op.token, "POST", p, b);
  const mk = async (title: string) => ((await (await call(op.token, "POST", "/v1/workapi/work", { kind: "feature", domain: "personal", title, assignee: "wa", body: "x" })).json()) as { id: string }).id;
  const a = await mk("A");
  const b = await mk("B");
  const view = async (id: string) => {
    const j = (await (await call(op.token, "GET", `/v1/workapi/work/${id}`)).json()) as { etag: string; item: unknown; body: string };
    return { etag: j.etag, text: JSON.stringify(j.item) + j.body };
  };
  const count = (text: string, needle: string) => text.split(needle).length - 1;
  const stop = async () => {
    await hub!.close();
    hubs.splice(hubs.indexOf(hub!), 1);
    hub = undefined;
  };
  const start = async () => {
    hub = await createHubServer({ dataDir, port, kbPollMs: 0, kbSettleMs: -1 });
    hubs.push(hub);
  };
  const outbox = new Outbox(outDir);
  const send = httpOutboxSender({ hubUrl: url, token: worker });
  return { call, op: op.token, a, b, view, count, stop, start, outbox, send, outDir };
}

describe("outbox end to end", () => {
  it("writes queued while the hub is down replay once, in order; a lost ack and a hub restart add nothing", async () => {
    const r = await rig();
    await r.stop(); // hub down
    const path = (id: string) => `/v1/workapi/work/${id}`;
    r.outbox.enqueue({ type: "work", wolf: "wa", method: "PATCH", path: path(r.a), body: { note: "one-note" } }, "w1");
    r.outbox.enqueue({ type: "work", wolf: "wa", method: "PATCH", path: path(r.a), body: { note: "two-note" } }, "w2");
    r.outbox.enqueue({ type: "record", wolf: "wa", method: "PATCH", path: path(r.b), body: { op: "recordAppend", lines: [line("rec-three")] } }, "w3");

    let t = Date.now();
    const down = await flushOutbox(r.outbox, r.send, { now: () => t });
    expect(down.done).toBe(0);
    expect(down.blocked?.type).toBe("work"); // stopped at the head: nothing overtook it
    expect(r.outbox.list().map((i) => i.type)).toEqual(["work", "work", "record"]);

    await r.start(); // hub back
    // lost ack: the hub applies the first item, the machine never hears (the sender throws after the answer), so nothing is removed
    const lossy = async (item: OutboxItem) => {
      const res = await r.send(item);
      if (item.idempotencyKey === r.outbox.list()[0]!.idempotencyKey) throw new Error("connection reset after apply");
      return res;
    };
    t += 10 * 60_000;
    const lost = await flushOutbox(r.outbox, lossy, { now: () => t });
    expect(lost.blocked?.lastError).toContain("connection reset");
    expect(r.outbox.list()).toHaveLength(3);
    expect(r.count((await r.view(r.a)).text, "one-note")).toBe(1);

    // restart between attempts: the stored answers persist
    await r.stop();
    await r.start();
    // The first send may hit a pooled socket the old hub closed: that is a transient failure, so the flusher backs off and retries.
    let done = 0;
    for (let pass = 0; pass < 3 && r.outbox.list().length; pass++) {
      t += 10 * 60_000;
      done += (await flushOutbox(r.outbox, r.send, { now: () => t })).done;
    }
    expect(done).toBe(3);
    expect(r.outbox.list()).toEqual([]);
    const a = await r.view(r.a);
    expect(r.count(a.text, "one-note")).toBe(1);
    expect(r.count(a.text, "two-note")).toBe(1);
    expect(a.text.indexOf("one-note")).toBeLessThan(a.text.indexOf("two-note")); // enqueue order in the log
    expect(r.count((await r.view(r.b)).text, "rec-three")).toBe(1);

    // flushing again sends nothing new
    const etag = a.etag;
    expect(await flushOutbox(r.outbox, r.send, { now: () => t })).toEqual({ done: 0 });
    expect((await r.view(r.a)).etag).toBe(etag);
  });

  it("a write queued with an If-Match from before an owner edit raises one card and overwrites nothing; approve applies it once, reject drops it", async () => {
    for (const decision of ["approve", "reject"] as const) {
      const r = await rig();
      const stale = (await r.view(r.a)).etag;
      await r.call(r.op, "PATCH", `/v1/workapi/work/${r.a}`, { note: "owner-edit" });
      r.outbox.enqueue({ type: "work", wolf: "wa", method: "PATCH", path: `/v1/workapi/work/${r.a}`, body: { note: "queued-edit" }, ifMatch: stale }, "w1");
      let t = Date.now();
      await flushOutbox(r.outbox, r.send, { now: () => t });
      const cards = ((await (await r.call(r.op, "GET", "/v1/work/requests?status=pending")).json()) as { requests: Array<{ id: string; kind: string }> }).requests;
      expect(cards.map((c) => c.kind)).toEqual(["conflict"]);
      const held = await r.view(r.a);
      expect(r.count(held.text, "owner-edit")).toBe(1);
      expect(held.text).not.toContain("queued-edit");
      await r.call(r.op, "POST", `/v1/work/requests/${cards[0]!.id}/${decision}`);
      t += 10 * 60_000;
      const res = await flushOutbox(r.outbox, r.send, { now: () => t });
      expect(res.heldResolved).toBe(1);
      expect(readdirSync(join(r.outDir, "conflicts"))).toEqual([]);
      const end = await r.view(r.a);
      expect(r.count(end.text, "owner-edit")).toBe(1);
      if (decision === "approve") {
        expect(r.count(end.text, "queued-edit")).toBe(1);
      } else {
        expect(end.text).not.toContain("queued-edit");
        expect(readdirSync(join(r.outDir, "rejected"))).toHaveLength(1);
      }
      await flushOutbox(r.outbox, r.send, { now: () => t + 20 * 60_000 });
      expect(r.count((await r.view(r.a)).text, "queued-edit")).toBe(decision === "approve" ? 1 : 0);
    }
  });
});
