/** End to end: machine outbox -> real in-process hub, across a hub outage and a hub restart (work-wolfpack-4lfwT79, F1c paths work-wolfpack-VSkv97Y). */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer, createTokenStore, type HubServer } from "@wolfpack/hubd";
import { contentHash } from "@wolfpack/kb-store/shared";
import { Outbox, flushOutbox, httpOutboxSender, type OutboxItem } from "./outbox.js";
import { packSeeder } from "../../../hubd/src/testing/pack-seed.js";

const temps: string[] = [];
const hubs: HubServer[] = [];
afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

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
    fetch(url + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "X-Wolf": "wa", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  const seed = packSeeder(url, { Authorization: `Bearer ${op.token}` });
  await seed.must(seed.workspace("personal"), "workspace personal");
  await seed.must(seed.machine("ha"), "machine ha");
  await seed.must(seed.wolf("wa", { host: "ha", domains: ["personal"] }), "wolf wa");
  const mk = async (title: string) =>
    ((await (await call(op.token, "POST", "/v1/work", { kind: "feature", domain: "personal", title, assignee: "wa", body: "x" })).json()) as { id: string }).id;
  const a = await mk("A");
  const b = await mk("B");
  const view = async (id: string) => {
    const j = (await (await call(op.token, "GET", `/v1/work/${id}`)).json()) as { etag: string; item: unknown; body: string };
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
  const etagA = (await view(a)).etag;
  const etagB = (await view(b)).etag;
  return { dataDir, call, op: op.token, a, b, etagA, etagB, view, count, stop, start, outbox, send, outDir };
}

describe("outbox end to end", () => {
  it("work and Record writes queued while the hub is down replay once, in order; a lost ack and a hub restart add nothing", async () => {
    const r = await rig();
    await r.stop(); // hub down
    // The second write to A expects the ETag the first leaves behind (same epoch, next revision).
    const next = (etag: string) => etag.replace(/\d+$/, (n) => String(Number(n) + 1));
    const patch = (id: string, note: string, ifMatch: string, key: string) =>
      r.outbox.enqueue({ type: "work", wolf: "wa", method: "PATCH", path: `/v1/work/${id}`, body: { note }, ifMatch }, key);
    patch(r.a, "one-note", r.etagA, "w1");
    patch(r.a, "two-note", next(r.etagA), "w2");
    r.outbox.enqueue(
      {
        type: "record",
        wolf: "wa",
        method: "POST",
        path: `/v1/work/${r.b}/record`,
        body: { lines: [{ kind: "decision", text: "rec-three" }] },
        ifMatch: r.etagB,
      },
      "w3",
    );

    let t = Date.now();
    const down = await flushOutbox(r.outbox, r.send, { now: () => t });
    expect(down.done).toBe(0);
    expect(down.blocked?.id).toBe("w1"); // stopped at the head: nothing overtook it
    expect(r.outbox.list().map((i) => i.id)).toEqual(["w1", "w2", "w3"]);

    await r.start(); // hub back
    // lost ack: the hub applies the first item, the machine never hears
    const lossy = async (item: OutboxItem) => {
      const res = await r.send(item);
      if (item.id === "w1") throw new Error("connection reset after apply");
      return res;
    };
    t += 10 * 60_000;
    const lost = await flushOutbox(r.outbox, lossy, { now: () => t });
    expect(lost.blocked?.lastError).toContain("connection reset");
    expect(r.outbox.list()).toHaveLength(3);
    expect(r.count((await r.view(r.a)).text, "one-note")).toBe(1);

    await r.stop(); // restart between attempts: the stored answers persist
    await r.start();
    // The first send may hit a pooled socket the old hub closed: a transient failure, so the flusher backs off and retries.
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

    const etag = a.etag;
    expect(await flushOutbox(r.outbox, r.send, { now: () => t })).toEqual({ done: 0 });
    expect((await r.view(r.a)).etag).toBe(etag);
  });

  it("contributions queued while the hub is down are delivered once each, in order, after it returns; a second flush stores nothing", async () => {
    const r = await rig();
    const mk = (topic: string, body: string) => ({
      from: "wa",
      denTopicId: topic,
      change: "create" as const,
      contentHash: contentHash(body),
      prevHash: null,
      domainHint: "personal",
      summary: `Summary ${topic}.`,
      submitted: "2026-12-01 10:00",
      body,
      origin: "crawl" as const,
    });
    await r.stop(); // hub down
    r.outbox.enqueueContribution("wa", mk("topic-one", "first body"), "c1");
    r.outbox.enqueueContribution("wa", mk("topic-two", "second body"), "c2");
    let t = Date.now();
    const down = await flushOutbox(r.outbox, r.send, { now: () => t });
    expect(down.done).toBe(0);
    expect(r.outbox.list().map((i) => i.id)).toEqual(["c1", "c2"]);

    await r.start(); // hub back
    let done = 0;
    for (let pass = 0; pass < 3 && r.outbox.list().length; pass++) {
      t += 10 * 60_000;
      done += (await flushOutbox(r.outbox, r.send, { now: () => t, types: ["contribution"] })).done;
    }
    expect(done).toBe(2);
    const stored = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? stored(join(dir, n)) : n.endsWith(".md") ? [join(dir, n)] : []));
    const files = stored(r.dataDir).filter((f) => /first body|second body/.test(readFileSync(f, "utf-8")));
    expect(files.filter((f) => readFileSync(f, "utf-8").includes("first body"))).toHaveLength(1);
    expect(files.filter((f) => readFileSync(f, "utf-8").includes("second body"))).toHaveLength(1);
    // in order: the hub names a file by its submit time, so the first topic's file sorts first within the lane
    expect(readFileSync(files.sort()[0]!, "utf-8")).toContain("first body");
    expect(await flushOutbox(r.outbox, r.send, { now: () => t })).toEqual({ done: 0 });
    expect(stored(r.dataDir).filter((f) => /first body|second body/.test(readFileSync(f, "utf-8")))).toHaveLength(2);
  });
});
