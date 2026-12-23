/**
 * Offline acceptance for F12 (work-wolfpack-o2W5Ebq): with the hub stopped, a wolf keeps reading (KB mirror through a signed device token
 * checked against the cached key, local work copy through task_query) and queues its writes; when the hub returns they replay once each.
 * Everything runs in temp dirs against the real in-process hub. Known hub gaps are marked skipped with the follow-up that closes them.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHubServer, createTokenStore, type HubServer } from "@wolfpack/hubd";
import createTasksExtension from "../../../memory-extension/unified-tasks.js";
import { WorkClient, WorkQueuedError } from "../../../memory-extension/work-client.js";
import { ensureDirectToken } from "../router/direct-token.js";
import { PackFileSchema, type PackFile } from "@wolfpack/protocol";
import { createPackRuntime } from "../services/pack-runtime.js";
import { Outbox, flushOutbox, httpOutboxSender, type OutboxItem } from "../services/outbox.js";
import { WorkerdServer } from "../router/proxy.js";
import { staticRegistry } from "../adapters/registry.js";
import { SigningKeyHolder } from "../router/signed-auth.js";
import { readWorkCopy, syncWorkCopy } from "@wolfpack/work/node";
import { packSeeder } from "../../../hubd/src/testing/pack-seed.js";

const temps: string[] = [];
const hubs: HubServer[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  while (closers.length) await closers.pop()!();
  while (hubs.length) await hubs.pop()!.close();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  temps.push(d);
  return d;
};

async function rig() {
  const dataDir = tmp("offline-hub-");
  const cfg = tmp("offline-cfg-");
  const copyDir = join(cfg, "work-copy");
  const mirror = join(cfg, "kb-mirror");
  mkdirSync(join(mirror, "acme", "entries"), { recursive: true });
  writeFileSync(join(mirror, "acme", "entries", "kb-acme-a1.md"), "---\nid: kb-acme-a1\ntitle: Ranger notes\n---\nBody text.\n");

  let hub: HubServer | undefined = await createHubServer({ dataDir, port: 0, kbPollMs: 0, kbSettleMs: -1 });
  hubs.push(hub);
  const url = hub.url;
  const port = Number(new URL(url).port);
  const store = createTokenStore(dataDir);
  const op = store.redeem(store.mintPairingCode({ kind: "console" }).code, "op", "console");
  store.setOwner(op.tokenId, true);
  const worker = store.redeem(store.mintPairingCode({ kind: "worker", hostId: "ha" }).code, "w", "worker", "ha").token;
  const device = store.redeem(store.mintPairingCode({ kind: "console", signed: true }).code, "phone", "console").signedToken!;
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
  const a = await mk("Alpha plan");
  const b = await mk("Howler plan");
  const c = await mk("Ranger plan");
  const text = async (id: string) => {
    const j = (await (await call(op.token, "GET", `/v1/work/${id}`)).json()) as { item: unknown; body: string };
    return JSON.stringify(j.item) + j.body;
  };
  const count = (s: string, needle: string) => s.split(needle).length - 1;

  // Online once: the machine syncs its work copy and caches the hub's public key. Then the hub goes away.
  await syncWorkCopy({ hubUrl: url, token: worker, wolf: "wa", dir: copyDir, now: () => Date.now() - 5 * 60_000 });
  const holder = new SigningKeyHolder(cfg);
  expect(await holder.refresh({ hubUrl: url, token: worker })).toBe(true);
  const srv = new WorkerdServer({
    registry: staticRegistry({}),
    directToken: () => ensureDirectToken(cfg),
    signedAuth: { key: () => holder.get(), machine: "howler" },
    kbRead: { mirrorDir: mirror, localDomains: () => ["acme"] },
  });
  const direct = await srv.listen();
  closers.push(() => srv.close());

  const stop = async () => {
    await hub!.close();
    hubs.splice(hubs.indexOf(hub!), 1);
    hub = undefined;
  };
  const start = async () => {
    hub = await createHubServer({ dataDir, port, kbPollMs: 0, kbSettleMs: -1 });
    hubs.push(hub);
  };
  return { url, worker, device, direct, copyDir, a, b, c, text, count, stop, start };
}

describe("offline acceptance: the hub is stopped, the wolf keeps working, the hub returns", () => {
  it("reads the KB mirror and the local work copy while the hub is down, and replays queued work, Record, activity and contribution writes once each, in order, after a lost ack", async () => {
    const r = await rig();
    await r.stop();

    // Reads with the hub down: the KB mirror through a signed token verified from the cached key...
    const kb = await fetch(`${r.direct}/direct/v1/kb/entries/kb-acme-a1?domain=acme`, { headers: { authorization: `Bearer ${r.device}` } });
    expect(kb.status).toBe(200);
    expect(await kb.json()).toMatchObject({ id: "kb-acme-a1", title: "Ranger notes", body: "Body text.\n" });
    // ... and the work copy through task_query, which says how old it is.
    vi.stubEnv("WORKERD_WORK_COPY_DIR", r.copyDir);
    vi.stubEnv("PI_SUBAGENT_AGENT", "");
    const den = tmp("offline-den-");
    const env = { WORK_ENDPOINT: r.url, WORK_TOKEN: r.worker } as never;
    const tasks = createTasksExtension({}, { wolfDen: den, wolfName: "wa", domains: ["personal"], wolfConfig: {}, env });
    const query = await tasks
      .tools!.find((t) => t.name === "task_query")!
      .execute({ domain: "personal" }, { cwd: den, wolfDen: den, wolfName: "wa", conversationId: 1 } as never);
    const answer = query.content[0].text as string;
    expect(answer).toContain("Alpha plan");
    expect(answer).toMatch(/from local copy, 5 min old/);

    // Writes with the hub down. The wolf's own work client queues a note carrying the copy's etag...
    const wolfBox = join(tmp("offline-wolfbox-"), "ob");
    const wolfClient = new WorkClient(r.url, r.worker, 3000, wolfBox);
    await expect(wolfClient.note(r.a, "wolf-note")).rejects.toBeInstanceOf(WorkQueuedError);
    // ... and workerd's outbox holds a work update, a Record append, an activity event and a contribution, in that order.
    const etagOf = (id: string) => readWorkCopy(r.copyDir)!.entries.find((e) => e.id === id)!.etag; // what a wolf reading the copy offline would send
    const outbox = new Outbox(tmp("offline-box-"));
    outbox.enqueue({ type: "work", wolf: "wa", method: "PATCH", path: `/v1/work/${r.b}`, body: { note: "one-note" }, ifMatch: etagOf(r.b) }, "w1");
    outbox.enqueue(
      {
        type: "record",
        wolf: "wa",
        method: "POST",
        path: `/v1/work/${r.c}/record`,
        body: { lines: [{ kind: "decision", text: "rec-two" }] },
        ifMatch: etagOf(r.c),
      },
      "w2",
    );
    const event = { v: 1, id: "ev-3", pack: "", ts: 1_700_000_000_000, ttlMs: 60_000, actor: { kind: "wolf", wolf: "wa" }, verb: "shipped" };
    outbox.enqueue({ type: "activity", wolf: "wa", method: "POST", path: "/v1/activity", body: { events: [event] } }, "ev-3");
    outbox.enqueue({ type: "contribution", wolf: "wa", method: "POST", path: "/v1/contributions", body: { denTopicId: "t" } }, "c4");
    let t = Date.now();
    const http = httpOutboxSender({ hubUrl: r.url, token: r.worker });
    expect((await flushOutbox(outbox, http, { now: () => t })).done).toBe(0); // nothing overtakes the head
    expect(outbox.list().map((i) => i.id)).toEqual(["w1", "w2", "ev-3", "c4"]);

    // The hub returns. The first attempt applies the work update and loses its ack; contributions ride the worker link (real delivery: contributions.link.integration.test.ts), so this pass only drains them through a stand-in.
    await r.start();
    const applied: string[] = []; // the order the hub applied items, by id
    const send = async (item: OutboxItem) => {
      if (item.type === "contribution") {
        return { status: 200 };
      }
      const res = await http(item);
      if (!applied.includes(item.id)) applied.push(item.id);
      if (item.id === "w1" && !lost.done) {
        lost.done = true;
        throw new Error("connection reset after apply");
      }
      return res;
    };
    const lost = { done: false };
    let done = 0;
    for (let pass = 0; pass < 6 && outbox.list().length; pass++) {
      t += 10 * 60_000;
      // the real flusher leaves contributions to the worker link (contributions.link.integration.test.ts), so this pass takes them too
      done += (await flushOutbox(outbox, send, { now: () => t, types: ["work", "record", "activity", "contribution"] })).done;
    }
    expect(outbox.list()).toEqual([]);
    expect(done).toBe(4);
    expect(applied).toEqual(["w1", "w2", "ev-3"]); // enqueue order
    expect(r.count(await r.text(r.b), "one-note")).toBe(1); // the lost ack did not apply it twice
    expect(r.count(await r.text(r.c), "rec-two")).toBe(1);

    // The wolf's own queued note replays once, with the copy's etag.
    await wolfClient.flush();
    expect(readdirSync(wolfBox).filter((f) => f.endsWith(".json"))).toEqual([]);
    expect(r.count(await r.text(r.a), "wolf-note")).toBe(1);
    await wolfClient.flush();
    expect(r.count(await r.text(r.a), "wolf-note")).toBe(1);
  });

  it("pack runtime: with the hub down it keeps the cached pack and restarts nothing; back with an unchanged ETag it writes nothing and restarts nothing", async () => {
    const dir = tmp("offline-pack-");
    const pack = PackFileSchema.parse({
      version: 1,
      revision: 1,
      pack: { id: "demo", name: "Demo pack", owner: "owner" },
      machines: { howler: { roles: ["worker"] } },
      wolves: { alpha: { machine: "howler" } },
    });
    let hubUp = true;
    const sent: Array<string | undefined> = [];
    const fetchPack = (async (_u: unknown, init?: RequestInit) => {
      if (!hubUp) throw new TypeError("fetch failed");
      const none = (init?.headers as Record<string, string> | undefined)?.["if-none-match"];
      sent.push(none);
      return none === '"e1.1"'
        ? new Response(null, { status: 304, headers: { etag: '"e1.1"' } })
        : new Response(JSON.stringify({ pack }), { status: 200, headers: { etag: '"e1.1"' } });
    }) as typeof fetch;
    const calls: Array<PackFile | undefined> = [];
    const rt = createPackRuntime({
      hubUrl: "http://hub.invalid",
      token: "t",
      stateDir: dir,
      fetch: fetchPack,
      localPollMs: 3_600_000,
      onChange: (_p, prev) => void calls.push(prev),
    });
    await rt.syncNow();
    expect(calls).toEqual([undefined]); // the first apply: no previous pack, so nothing restarts
    const held = rt.pack();

    hubUp = false;
    await rt.syncNow();
    expect(rt.pack()?.pack.id).toBe("demo"); // still the cached pack
    hubUp = true;
    await rt.syncNow(); // 304
    expect(sent.at(-1)).toBe('"e1.1"'); // a conditional request
    expect(rt.pack()).toBe(held); // the same pack object: nothing was re-read or re-written
    expect(calls).toHaveLength(1); // no change callback, so no restart
  });

  // The work and Record writes above replay on /v1/work (F7-3): the lost ack above is the Idempotency-Key dedupe, and outbox.conflict.test.ts covers the card.
  // The real hub cannot dedupe a replayed activity batch until F11 adds it; the stand-in hub test in activity-feed.test.ts covers the outbox side.
  it.todo("real hub: an activity event replayed after a lost ack is stored once (waits on F11 activity dedupe)");
});
