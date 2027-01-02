/** F15 thread relay at the hub: /v1/threads routes reach the owning machine over a real WebSocket link; a fake machine answers with link frames. */
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { connect } from "node:net";
import {
  findV1Route,
  LINK_PROTOCOL_VERSION,
  LINK_RELAY_MAX_BODY,
  LINK_RELAY_CHUNK_BYTES,
  parseLinkFrame,
  type LinkFrame,
  type ThreadRelaySettings,
} from "@wolfpack/protocol";
import { createTokenStore } from "../auth/auth.js";
import { createHubServer, type HubServer } from "../../server.js";
import { OP, seedTokens } from "../../testing/tokens.js";
import { packSeeder } from "../../testing/pack-seed.js";

type Req = Extract<LinkFrame, { t: "req" }>;
let dir = "";
let hub: HubServer;
let store: ReturnType<typeof createTokenStore>;
const open: WebSocket[] = [];

async function start(threadRelay?: Partial<ThreadRelaySettings>) {
  dir = mkdtempSync(join(tmpdir(), "hubd-threads-"));
  seedTokens(dir);
  hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30, threadRelay });
  store = createTokenStore(dir);
}
beforeEach(() => start());
afterEach(async () => {
  for (const w of open.splice(0)) w.terminate();
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function eventually(cond: () => unknown, what: string, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(10);
  }
}
const mint = (kind: "worker" | "console", hostId?: string) => {
  const { code } = store.mintPairingCode({ kind, ...(hostId ? { hostId } : {}) });
  return store.redeem(code, "t", kind, hostId).token;
};
const get = (path: string, headers: Record<string, string> = OP) => fetch(`${hub.url}${path}`, { headers });
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
const ev = (id: string, o: unknown) => `id: ${id}\ndata: ${JSON.stringify(o)}\n\n`;

/** A fake machine: serves `wolves` on host `hostId`; `onReq` answers each relayed request. */
async function machine(hostId: string, wolves: string[], onReq: (m: Machine, r: Req) => void = () => {}, helloExtra: Record<string, unknown> = {}) {
  const r = await packSeeder(hub.url, OP).wolf(wolves[0], { domains: [] });
  if (!r.ok && r.status !== 409) throw new Error(`register: ${r.status}`);
  for (const w of wolves.slice(1)) await packSeeder(hub.url, OP).wolf(w, { domains: [] });
  const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: `Bearer ${mint("worker", hostId)}` } });
  open.push(ws);
  const frames: LinkFrame[] = [];
  const m: Machine = {
    ws,
    frames,
    send: (f) => ws.send(JSON.stringify(f)),
    reqs: () => frames.filter((f): f is Req => f.t === "req"),
  };
  ws.on("message", (d) => {
    const p = parseLinkFrame(d.toString());
    if (!p.ok) return;
    frames.push(p.frame);
    if (p.frame.t === "req") onReq(m, p.frame);
  });
  await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  m.send({
    t: "hello",
    v: LINK_PROTOCOL_VERSION,
    hostId,
    laptop: false,
    wolves: wolves.map((name) => ({ name, domains: [] })),
    kbRevisions: {},
    ...helloExtra,
  });
  await eventually(() => frames.some((f) => f.t === "welcome"), "welcome");
  return m;
}
interface Machine {
  ws: WebSocket;
  frames: LinkFrame[];
  send: (f: unknown) => void;
  reqs: () => Req[];
}
const json = (m: Machine, r: Req, status: number, body: unknown) => {
  m.send({ t: "res", id: r.id, status, headers: { "content-type": "application/json" } });
  m.send({ t: "chunk", id: r.id, seq: 0, enc: "b64", data: enc(body) });
  m.send({ t: "end", id: r.id });
};
const sseHead = (m: Machine, r: Req) => m.send({ t: "res", id: r.id, status: 200, headers: { "content-type": "text/event-stream" } });
const sseChunk = (m: Machine, r: Req, seq: number, text: string) => m.send({ t: "chunk", id: r.id, seq, enc: "utf8", data: text });

describe("hub thread relay", () => {
  it("relays a thread read to the machine that owns the wolf named by the id prefix", async () => {
    await machine("box", ["alpha"], (m, r) => json(m, r, 200, { id: "alpha/home", wolf: "alpha" }));
    const r = await get("/v1/threads/alpha%2Fhome");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ id: "alpha/home", wolf: "alpha" });
  });

  it("passes ?limit&before through to the machine and relays the thread context read", async () => {
    const ctx = { tokens: 10, compactions: { count: 0 }, compacting: false };
    const m = await machine("box", ["alpha"], (mm, r) => json(mm, r, 200, r.path.endsWith("/context") ? ctx : { id: "alpha/home" }));
    expect((await get("/v1/threads/alpha%2Fhome?limit=5&before=m9")).status).toBe(200);
    const c = await get("/v1/threads/alpha%2Fhome/context");
    expect(await c.json()).toEqual(ctx);
    const paths = m.reqs().map((q) => q.path);
    expect(paths[0]).toContain("limit=5&before=m9");
    expect(paths[1]).toMatch(/\/context$/);
  });

  it("relays the thread git row from the machine that owns the wolf, and the no-worktree answer as it is", async () => {
    const row = { branch: "feat/x", base: "main", ahead: 2, behind: 1, dirty: true, changed: 3, head: { sha: "a".repeat(40), subject: "add x" } };
    const m = await machine("box", ["alpha", "wolf2"], (mm, r) => json(mm, r, 200, r.path.includes("wolf2") ? { worktree: null } : row));
    const a = await get("/v1/threads/alpha%2Ffeat/git");
    expect(a.status).toBe(200);
    expect(await a.json()).toEqual(row);
    expect(await (await get("/v1/threads/wolf2%2Fhome/git")).json()).toEqual({ worktree: null });
    expect(m.reqs()[0]!.path).toMatch(/\/git$/);
  });

  it("answers the children list as a v1 page whether the machine answers {items} or an older wolfd's {threads}", async () => {
    const kid = { id: "alpha/sub1", wolf: "alpha", title: "sub" };
    await machine("box", ["alpha", "wolf2"], (mm, r) => json(mm, r, 200, r.path.includes("wolf2") ? { items: [kid], next: null } : { threads: [kid] }));
    expect(await (await get("/v1/threads/alpha%2Fhome/children")).json()).toEqual({ items: [kid], next: null });
    expect(await (await get("/v1/threads/wolf2%2Fhome/children?all=1")).json()).toEqual({ items: [kid], next: null });
  });

  it("answers a list the caller already holds with 304 and no body, and in full once it changed", async () => {
    let title = "sub";
    await machine("box", ["alpha"], (mm, r) =>
      json(mm, r, 200, { items: [{ id: "alpha/sub1", wolf: "alpha", title: r.path.includes("children") ? title : `${title}-home` }], next: null }),
    );
    for (const path of ["/v1/threads/alpha%2Fhome/children", "/v1/threads?wolf=alpha", "/v1/threads", "/v1/presence"]) {
      const first = await get(path);
      const etag = first.headers.get("etag")!;
      expect(first.headers.get("cache-control"), path).toBe("private, no-cache");
      await first.text();
      const again = await get(path, { ...OP, "if-none-match": etag });
      if (path === "/v1/presence") continue;
      expect(again.status, path).toBe(304);
      expect(await again.text(), path).toBe("");
    }
    const held = (await get("/v1/threads/alpha%2Fhome/children")).headers.get("etag")!;
    title = "renamed";
    const changed = await get("/v1/threads/alpha%2Fhome/children", { ...OP, "if-none-match": held });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ items: [{ id: "alpha/sub1", wolf: "alpha", title: "renamed" }], next: null });
  });

  it("never passes off a list the machine broke off after its head as a complete answer", async () => {
    await machine("box", ["alpha"], (m, r) => {
      m.send({ t: "res", id: r.id, status: 200, headers: { "content-type": "application/json" } });
      m.send({ t: "chunk", id: r.id, seq: 0, enc: "b64", data: Buffer.from('{"items":[').toString("base64") });
      m.send({ t: "rerr", id: r.id, code: "boom" });
    });
    const r = await get("/v1/threads?wolf=alpha");
    expect(r.status).toBe(502);
    expect(r.headers.get("etag")).toBeNull();
  });

  it("stops holding a list that outgrows the relay's buffer cap", async () => {
    await machine("box", ["alpha"], (m, r) => {
      m.send({ t: "res", id: r.id, status: 200, headers: { "content-type": "application/json" } });
      const data = "x".repeat(LINK_RELAY_CHUNK_BYTES);
      for (let seq = 0; seq < 70; seq++) m.send({ t: "chunk", id: r.id, seq, enc: "utf8", data });
      m.send({ t: "end", id: r.id });
    });
    expect((await get("/v1/threads?wolf=alpha")).status).toBe(502);
  });

  it("sends the thread list again when only the unavailable wolves changed", async () => {
    await machine("box", ["alpha"], (m, r) => json(m, r, 200, { items: [], next: null }));
    const before = await get("/v1/threads");
    await packSeeder(hub.url, OP).wolf("ranger", { domains: [] });
    const after = await get("/v1/threads", { ...OP, "if-none-match": before.headers.get("etag")! });
    expect(after.status).toBe(200);
    expect(after.headers.get("x-wolfpack-unavailable")).toContain("ranger");
  });

  it("relays the thread cost totals from the machine that owns the wolf", async () => {
    const cost = { input: 15, output: 30, cacheRead: 45, cacheWrite: 60, calls: 2, usd: 0.75, partial: true, since: "2026-12-01T00:00:00.000Z" };
    const m = await machine("box", ["alpha"], (mm, r) => json(mm, r, 200, cost));
    const r = await get("/v1/threads/alpha%2Fhome/cost");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(cost);
    expect(m.reqs()[0]!.path).toMatch(/\/cost$/);
  });

  it("streams thread frames to the client in order with their cursors intact, even when a block is split across chunks", async () => {
    const e1 = ev("b1:1", { type: "text-delta", id: 1, text: "a" });
    const e2 = ev("b1:2", { type: "text-delta", id: 2, text: "b" });
    await machine("box", ["alpha"], (m, r) => {
      sseHead(m, r);
      sseChunk(m, r, 0, `${e1}: ka\n\n${e2.slice(0, 10)}`);
      sseChunk(m, r, 1, `${e2.slice(10)}data: [DONE]\n\n`);
      m.send({ t: "end", id: r.id });
    });
    const r = await get("/v1/threads/alpha%2Fhome/stream");
    expect(r.status).toBe(200);
    expect(await r.text()).toBe(`${e1}: ka\n\n${e2}data: [DONE]\n\n`);
  });

  it("rejects a malformed thread frame from the machine: the stream ends without it and the machine is told to cancel", async () => {
    const good = ev("b1:1", { type: "text-delta", id: 1, text: "a" });
    const m = await machine("box", ["alpha"], (mm, r) => {
      sseHead(mm, r);
      sseChunk(mm, r, 0, good);
      sseChunk(mm, r, 1, ev("not-a-cursor", { type: "text-delta", id: 2 }));
    });
    const r = await get("/v1/threads/alpha%2Fhome/stream");
    const got: string[] = [];
    try {
      const reader = r.body!.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got.push(Buffer.from(value).toString());
      }
    } catch {
      /* the hub destroys the response */
    }
    expect(got.join("")).not.toContain("not-a-cursor");
    expect(got.join("")).toContain('"type":"error"'); // the same closing error frame as any other failure after the head
    await eventually(() => m.frames.some((f) => f.t === "cancel"), "cancel");
  });

  it("answers 502 when the machine's error body is over the 64 KiB cap, never a truncated JSON body", async () => {
    await machine("box", ["alpha"], (mm, r) => {
      mm.send({ t: "res", id: r.id, status: 500, headers: { "content-type": "application/json" } });
      const text = JSON.stringify({ code: "engine_error", message: "x".repeat(100_000) });
      for (let i = 0, s = 0; i < text.length; i += 32_000) mm.send({ t: "chunk", id: r.id, seq: s++, enc: "utf8", data: text.slice(i, i + 32_000) });
      mm.send({ t: "end", id: r.id });
    });
    const r = await get("/v1/threads/alpha%2Fhome/stream");
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ error: { code: "engine_error" } });
  });

  /** Open a thread stream through the hub and read it as text. */
  async function open(headers: Record<string, string> = {}) {
    const ac = new AbortController();
    const r = await fetch(`${hub.url}/v1/threads/alpha%2Fhome/stream`, { headers: { ...OP, ...headers }, signal: ac.signal });
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    const s = { text: "", ended: false, status: r.status, close: () => ac.abort() };
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          s.text += dec.decode(value, { stream: true });
        }
      } catch {
        /* aborted or destroyed */
      }
      s.ended = true;
    })();
    return s;
  }
  const ids = (text: string) => [...text.matchAll(/^id: (\S+)\ndata:/gm)].map((m) => m[1]);
  /** A machine that keeps every thread stream open; `emit(n)` sends event b1:n on the latest one. */
  async function streamMachine() {
    const m = await machine("box", ["alpha"], (mm, r) => sseHead(mm, r));
    let seq = 0;
    const emit = (n: number, pad = 0, type = "text-delta") => {
      const r = m.reqs()[m.reqs().length - 1];
      const text = ev(`b1:${n}`, { type, id: n, upToId: n, entries: [], text: "x".repeat(pad) });
      for (let at = 0; at < text.length; at += 150_000) sseChunk(m, r, ++seq, text.slice(at, at + 150_000)); // a long thread's snapshot arrives in several link chunks
    };
    return { m, emit };
  }

  it("a client reconnecting with Last-Event-ID inside the ring gets exactly the missed frames, once and in order, then live, from one upstream", async () => {
    const { m, emit } = await streamMachine();
    const a = await open();
    for (const n of [1, 2, 3]) emit(n);
    await eventually(() => ids(a.text).length === 3, "a sees 1-3");
    a.close();
    for (const n of [4, 5]) emit(n); // missed while no client is attached
    const b = await open({ "Last-Event-ID": "b1:2" });
    await eventually(() => ids(b.text).length === 3, "replay 3-5");
    emit(6);
    await eventually(() => ids(b.text).length === 4, "live 6");
    expect(ids(b.text)).toEqual(["b1:3", "b1:4", "b1:5", "b1:6"]);
    expect(m.reqs()).toHaveLength(1);
    b.close();
  });

  it("two subscribers share one upstream stream and both see every frame", async () => {
    const { m, emit } = await streamMachine();
    const a = await open();
    emit(1);
    await eventually(() => ids(a.text).length === 1, "a sees 1");
    const b = await open({ "Last-Event-ID": "b1:1" });
    emit(2);
    await eventually(() => ids(a.text).length === 2 && ids(b.text).length === 1, "both see 2");
    expect(ids(a.text)).toEqual(["b1:1", "b1:2"]);
    expect(ids(b.text)).toEqual(["b1:2"]);
    expect(m.reqs()).toHaveLength(1);
    a.close();
    b.close();
  });

  it("a cursor outside the ring re-opens the upstream without a cursor so the machine's snapshot is the resync", async () => {
    const { m, emit } = await streamMachine();
    const a = await open();
    emit(1);
    await eventually(() => ids(a.text).length === 1, "a sees 1");
    const b = await open({ "Last-Event-ID": "other:9" });
    await eventually(() => m.reqs().length === 2, "second upstream request");
    expect(m.reqs()[1].headers["last-event-id"]).toBeUndefined();
    const r = m.reqs()[1];
    sseChunk(m, r, 1, ev("b2:5", { type: "snapshot", upToId: 5, entries: [] }));
    await eventually(() => ids(b.text).length === 1 && ids(a.text).length === 2, "snapshot to both");
    expect(ids(b.text)).toEqual(["b2:5"]);
    a.close();
    b.close();
  });

  it("pings an idle stream every pingMs with an id-only frame carrying the latest cursor", async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
    await start({ pingMs: 80 });
    const { emit } = await streamMachine();
    const a = await open();
    await eventually(() => a.status === 200, "head");
    await eventually(() => a.text.includes(": ping\n\n"), "comment ping before any cursor");
    emit(1);
    await eventually(() => a.text.includes("b1:1\ndata:") && (a.text.match(/id: b1:1\n\n/g)?.length ?? 0) >= 2, "two id-only pings with the cursor");
    a.close();
  });

  it("closes a stalled client alone, and it resumes by cursor with no gap and no duplicate", async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
    await start({ stallBytes: 128 * 1024 });
    const { emit } = await streamMachine();
    const healthy = await open();
    await eventually(() => healthy.status === 200, "head");
    const sock = connect(Number(new URL(hub.url).port), "127.0.0.1");
    await new Promise<void>((r) => sock.once("connect", () => r()));
    sock.write(`GET /v1/threads/alpha%2Fhome/stream HTTP/1.1\r\nHost: x\r\nAuthorization: ${OP.Authorization}\r\n\r\n`);
    await eventually(() => sock.bytesRead > 0, "stalled client head");
    sock.pause();
    const total = 150;
    // Hub and clients share this event loop. Emit in batches of 3 frames (~90 KB, under stallBytes) and wait until the healthy client has
    // read each batch, so it never queues anything on the hub whatever the load; only the paused socket accumulates.
    for (let n = 1; n <= total; n++) {
      emit(n, 30_000);
      if (n % 3 === 0 || n === total) await eventually(() => ids(healthy.text).length === n, `healthy client got frame ${n}`, 15_000);
    }
    let got = "";
    let closed = false;
    sock.on("data", (d) => (got += d.toString()));
    sock.on("close", () => (closed = true));
    sock.resume();
    await eventually(() => closed, "stalled client closed", 15_000);
    const complete = got.split("\n\n").slice(0, -1).join("\n\n");
    const seen = ids(complete);
    expect(seen.length).toBeLessThan(total);
    const last = seen[seen.length - 1] ?? "b1:0";
    const resumed = await open({ "Last-Event-ID": last });
    const rest = Array.from({ length: total - Number(last.split(":")[1]) }, (_, i) => `b1:${Number(last.split(":")[1]) + 1 + i}`);
    await eventually(() => ids(resumed.text).length === rest.length, "resumed frames", 15_000);
    expect(ids(resumed.text)).toEqual(rest);
    healthy.close();
    resumed.close();
  }, 20_000);

  it("does not close a draining client whose single frame is larger than stallBytes", async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
    await start({ stallBytes: 64 * 1024 });
    const { emit } = await streamMachine();
    const a = await open();
    await eventually(() => a.status === 200, "head");
    emit(1, 200_000);
    await eventually(() => ids(a.text).length === 1, "big frame delivered", 15_000);
    emit(2);
    await eventually(() => ids(a.text).length === 2, "stream still live");
    expect(a.ended).toBe(false);
    a.close();
  }, 20_000);

  it("does not close a draining client when live frames follow a frame larger than stallBytes back to back", async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
    await start({ stallBytes: 64 * 1024 });
    const { emit } = await streamMachine();
    const a = await open();
    await eventually(() => a.status === 200, "head");
    emit(1, 200_000);
    for (let n = 2; n <= 6; n++) emit(n);
    await eventually(() => ids(a.text).length === 6, "all frames delivered", 15_000);
    expect(a.ended).toBe(false);
    a.close();
  }, 20_000);

  it("closes a client that never drains repeated oversize frames well before the no-progress timeout", async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
    await start({ stallBytes: 64 * 1024, stallMs: 60_000 });
    const { emit } = await streamMachine();
    const sock = connect(Number(new URL(hub.url).port), "127.0.0.1");
    await new Promise<void>((r) => sock.once("connect", () => r()));
    sock.write(`GET /v1/threads/alpha%2Fhome/stream HTTP/1.1\r\nHost: x\r\nAuthorization: ${OP.Authorization}\r\n\r\n`);
    await eventually(() => sock.bytesRead > 0, "head");
    sock.pause();
    let closed = false;
    sock.on("close", () => (closed = true));
    for (let n = 1; n <= 100; n++) emit(n, 200_000);
    await new Promise((r) => setTimeout(r, 1000)); // far inside stallMs: only the byte bound can have cut it
    sock.resume();
    await eventually(() => closed, "cut by the byte bound", 5_000);
  }, 20_000);

  it("still closes a client that never drains a huge frame, after the no-progress timeout", async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
    await start({ stallBytes: 64 * 1024, stallMs: 300 });
    const { emit } = await streamMachine();
    const sock = connect(Number(new URL(hub.url).port), "127.0.0.1");
    await new Promise<void>((r) => sock.once("connect", () => r()));
    sock.write(`GET /v1/threads/alpha%2Fhome/stream HTTP/1.1\r\nHost: x\r\nAuthorization: ${OP.Authorization}\r\n\r\n`);
    await eventually(() => sock.bytesRead > 0, "head");
    sock.pause();
    let closed = false;
    sock.on("close", () => (closed = true));
    for (let n = 1; n <= 40; n++) emit(n, 200_000);
    await new Promise((r) => setTimeout(r, 1500)); // well past stallMs while the client reads nothing
    sock.resume();
    await eventually(() => closed, "never-draining client closed", 15_000);
  }, 20_000);

  it("keeps a held idle stream open past stallMs when upstream sends only keepalive comments", async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
    await start({ stallMs: 150, headTimeoutMs: 150 });
    const { m } = await streamMachine();
    const a = await open({ "Last-Event-ID": "b1:0" });
    const r = m.reqs()[0]!;
    for (let i = 1; i <= 4; i++) {
      await sleep(100);
      sseChunk(m, r, i, ": ka\n\n");
    }
    expect(a.ended).toBe(false); // 400ms, well past stallMs, with 0 frames
    expect(a.text).not.toContain("error");
    a.close();
  });

  it("a dropped link ends open thread streams with an error frame, not a hang", async () => {
    const { m, emit } = await streamMachine();
    const a = await open();
    emit(1);
    await eventually(() => ids(a.text).length === 1, "a sees 1");
    m.ws.close();
    await eventually(() => a.ended, "stream ended");
    expect(a.text).toContain('"type":"error"');
    expect(a.text.indexOf("b1:1")).toBeLessThan(a.text.indexOf('"type":"error"'));
  });

  it("answers an offline machine's thread at once with 503 naming the presence, never hanging", async () => {
    await packSeeder(hub.url, OP).wolf("ranger", { domains: [] });
    const r = await get("/v1/threads/ranger%2Fhome");
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: { code: "machine_offline", details: { presence: "offline" } } });
  });

  it("a machine that never answers gives 504 machine_timeout and gets a cancel", async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
    await start({ headTimeoutMs: 150 });
    const m = await machine("box", ["alpha"]);
    const r = await get("/v1/threads/alpha%2Fhome");
    expect(r.status).toBe(504);
    expect(await r.json()).toMatchObject({ error: { code: "machine_timeout" } });
    await eventually(() => m.frames.some((f) => f.t === "cancel"), "cancel");
  });

  it("a worker token cannot reach the thread relay", async () => {
    await machine("box", ["alpha"], (m, r) => json(m, r, 200, {}));
    expect((await get("/v1/threads/alpha%2Fhome", { Authorization: `Bearer ${mint("worker", "box")}` })).status).toBe(403);
    // A wolf-scoped token is a worker token too: refused on the per-wolf route and on the cross-wolf list alike, so it never sees another wolf's threads.
    const { code } = store.mintPairingCode({ kind: "worker", hostId: "box", scope: "wolf:alpha@box" });
    const wolfAuth = { Authorization: `Bearer ${store.redeem(code, "t", "worker", "box").token}` };
    expect((await get("/v1/threads/alpha%2Fhome", wolfAuth)).status).toBe(403);
    expect((await get("/v1/threads", wolfAuth)).status).toBe(403);
  });

  it("relays a workspace's branch tree to the wolf that hosts it; an unhosted workspace is 404 and a worker token is refused", async () => {
    const post = (path: string, body: unknown) =>
      fetch(`${hub.url}${path}`, { method: "POST", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/v1/workspaces", { name: "ranger" })).status).toBe(201);
    expect((await post("/v1/workspaces", { name: "empty" })).status).toBe(201);
    expect((await packSeeder(hub.url, OP).wolf("alpha", { domains: ["ranger"] })).status).toBe(201);
    const tree = { workspace: "ranger", home: "main", branches: [] };
    const m = await machine("box", ["alpha"], (mm, r) => json(mm, r, 200, tree), { wolves: [{ name: "alpha", domains: ["ranger"] }] });
    const r = await get("/v1/workspaces/ranger/branches");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(tree);
    // The machine's workerd routes by the wolf query: the path alone names no wolf.
    expect(m.reqs()[0]!.path).toBe("/v1/workspaces/ranger/branches?wolf=alpha");
    expect((await get("/v1/workspaces/empty/branches")).status).toBe(404);
    expect((await get("/v1/workspaces/ranger/branches", { Authorization: `Bearer ${mint("worker", "box")}` })).status).toBe(403);
  });

  it("branch tree prefers a connected wolf over an earlier offline one, and is 503 when none is connected", async () => {
    const post = (path: string, body: unknown) =>
      fetch(`${hub.url}${path}`, { method: "POST", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/v1/workspaces", { name: "ranger" })).status).toBe(201);
    expect((await packSeeder(hub.url, OP).wolf("alpha", { domains: ["ranger"] })).status).toBe(201);
    expect((await packSeeder(hub.url, OP).wolf("beta", { domains: ["ranger"] })).status).toBe(201);
    const tree = { workspace: "ranger", home: "main", branches: [] };
    const a = await machine("box1", ["alpha"], (mm, r) => json(mm, r, 200, tree), { wolves: [{ name: "alpha", domains: ["ranger"] }] });
    const b = await machine("box2", ["beta"], (mm, r) => json(mm, r, 200, tree), { wolves: [{ name: "beta", domains: ["ranger"] }] });
    a.ws.close();
    await sleep(150);
    expect((await get("/v1/workspaces/ranger/branches")).status).toBe(200);
    expect(a.reqs()).toHaveLength(0);
    expect(b.reqs()).toHaveLength(1);
    b.ws.close();
    await sleep(150);
    expect((await get("/v1/workspaces/ranger/branches")).status).toBe(503);
  });

  it("branch tree moves past a wolf that does not serve the workspace to the one with the checkout; all 404 stays 404", async () => {
    const post = (path: string, body: unknown) =>
      fetch(`${hub.url}${path}`, { method: "POST", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/v1/workspaces", { name: "ranger" })).status).toBe(201);
    expect((await packSeeder(hub.url, OP).wolf("alpha", { domains: ["ranger"] })).status).toBe(201);
    expect((await packSeeder(hub.url, OP).wolf("beta", { domains: ["ranger"] })).status).toBe(201);
    const tree = { workspace: "ranger", home: "main", branches: [{ name: "feat/x" }] };
    const notServed = (mm: Machine, r: Req) => json(mm, r, 404, { error: { code: "not_found", message: "workspace ranger is not served by this wolf" } });
    const a = await machine("box1", ["alpha"], notServed, { wolves: [{ name: "alpha", domains: ["ranger"] }] });
    const b = await machine("box2", ["beta"], (mm, r) => json(mm, r, 200, tree), { wolves: [{ name: "beta", domains: ["ranger"] }] });
    const r = await get("/v1/workspaces/ranger/branches");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(tree);
    expect(a.reqs()[0]!.path).toBe("/v1/workspaces/ranger/branches?wolf=alpha");
    expect(b.reqs()[0]!.path).toBe("/v1/workspaces/ranger/branches?wolf=beta");
  });

  it("branch tree is 404 when every subscribed wolf answers not served", async () => {
    const post = (path: string, body: unknown) =>
      fetch(`${hub.url}${path}`, { method: "POST", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/v1/workspaces", { name: "ranger" })).status).toBe(201);
    expect((await packSeeder(hub.url, OP).wolf("alpha", { domains: ["ranger"] })).status).toBe(201);
    expect((await packSeeder(hub.url, OP).wolf("beta", { domains: ["ranger"] })).status).toBe(201);
    const notServed = (mm: Machine, r: Req) => json(mm, r, 404, { error: { code: "not_found", message: "workspace ranger is not served by this wolf" } });
    await machine("box1", ["alpha"], notServed, { wolves: [{ name: "alpha", domains: ["ranger"] }] });
    await machine("box2", ["beta"], notServed, { wolves: [{ name: "beta", domains: ["ranger"] }] });
    expect((await get("/v1/workspaces/ranger/branches")).status).toBe(404);
  });

  it("each thread id resolves to exactly the one machine that hosts its wolf; an unprefixed or unknown-wolf id is a clean 404 and no machine sees a request", async () => {
    const who = (name: string) => (m: Machine, r: Req) => json(m, r, 200, { served_by: name });
    const a = await machine("box", ["alpha"], who("box"));
    const b = await machine("den", ["ranger"], who("den"));
    const served = async (id: string) => ((await (await get(`/v1/threads/${encodeURIComponent(id)}`)).json()) as { served_by: string }).served_by;
    expect(await served("alpha/home")).toBe("box");
    expect(await served("alpha/feature-AbC1234")).toBe("box");
    expect(await served("ranger/home")).toBe("den");
    expect(await served("ranger/sub-1a2b3c4d")).toBe("den");
    const before = [a.reqs().length, b.reqs().length];
    for (const id of ["home", "ghost/home", "/home"]) {
      const r = await get(`/v1/threads/${encodeURIComponent(id)}`);
      expect(r.status).toBe(404);
      expect(((await r.json()) as { error: { code: string } }).error.code).toBe("not_found");
    }
    expect((await get(`/v1/threads/${encodeURIComponent("ghost/home")}/stream`)).status).toBe(404);
    expect([a.reqs().length, b.reqs().length]).toEqual(before);
  });

  it("the cross-wolf list merges the wolves of online hosts and reports the wolves of an offline host", async () => {
    await machine("box", ["alpha"], (m, r) => json(m, r, 200, { threads: [{ id: "alpha/home", wolf: "alpha", kind: "home", title: "Home" }] }));
    const gone = await machine("den", ["ranger"]);
    gone.ws.close();
    // The answer is a v1 page; the wolves the hub could not ask are named in the X-Wolfpack-Unavailable header.
    let body: { items: { id: string }[]; next: string | null } = { items: [], next: null };
    let unavailable: string | null = null;
    for (let i = 0; i < 200 && !unavailable; i++) {
      const r = await get("/v1/threads"); // the hub notices the closed link a moment after the socket closes
      expect(r.status).toBe(200);
      unavailable = r.headers.get("x-wolfpack-unavailable");
      body = (await r.json()) as typeof body;
      if (!unavailable) await sleep(10);
    }
    expect(body).toEqual({ items: [{ id: "alpha/home", wolf: "alpha", kind: "home", title: "Home" }], next: null });
    expect(JSON.parse(decodeURIComponent(unavailable!))).toEqual([{ wolf: "ranger", presence: "offline" }]);
  });

  it("an unfiltered list asks each wolf by ?wolf= as workerd requires, and returns both wolves' threads", async () => {
    // workerd routes /v1/threads by ?wolf= and answers 404 "unknown wolf" without it.
    const workerd = (m: Machine, r: Req) => {
      const wolf = new URL(r.path, "http://x").searchParams.getAll("wolf");
      if (wolf.length !== 1) return json(m, r, 404, { error: "unknown wolf" });
      json(m, r, 200, { threads: [{ id: `${wolf[0]}/home`, wolf: wolf[0], kind: "home", title: "Home" }] });
    };
    await machine("box", ["alpha", "beta"], workerd);
    const r = await get("/v1/threads?limit=5");
    expect(r.status).toBe(200);
    const body = (await r.json()) as { items: { id: string }[]; next: string | null };
    expect(body.items.map((t) => t.id).sort()).toEqual(["alpha/home", "beta/home"]);
    expect(body.next).toBeNull();
    expect(r.headers.get("x-wolfpack-unavailable")).toBeNull();
  });

  it("merges a wolf that answers the v1 {items,next} page with one that still answers the legacy {threads} list", async () => {
    await machine("box", ["alpha", "beta"], (m, r) => {
      const wolf = new URL(r.path, "http://x").searchParams.get("wolf");
      const t = [{ id: `${wolf}/home`, wolf, kind: "home", title: "Home" }];
      json(m, r, 200, wolf === "alpha" ? { items: t, next: null } : { threads: t });
    });
    const r = await get("/v1/threads");
    expect(r.status).toBe(200);
    const body = (await r.json()) as { items: { id: string }[]; next: string | null };
    expect(body.items.map((t) => t.id).sort()).toEqual(["alpha/home", "beta/home"]);
    expect(r.headers.get("x-wolfpack-unavailable")).toBeNull();
  });

  /** A machine whose list answer is 200 with a body that is not JSON: the hub reports it as unavailable with the parser's words. */
  const garbled = (text: string) => (m: Machine, r: Req) => {
    m.send({ t: "res", id: r.id, status: 200, headers: { "content-type": "application/json" } });
    m.send({ t: "chunk", id: r.id, seq: 0, enc: "utf8", data: text });
    m.send({ t: "end", id: r.id });
  };

  it("sends the unavailable wolves as percent-encoded JSON: a newline and non-ASCII text in a message cannot break the header", async () => {
    await machine("box", ["alpha"], garbled('{"threads": \nnaïve ünï}'));
    const r = await get("/v1/threads");
    expect(r.status).toBe(200);
    const raw = r.headers.get("x-wolfpack-unavailable")!;
    expect(raw).toMatch(/^[\x21-\x7e]+$/); // printable ASCII only: no raw newline, no raw non-ASCII
    const list = JSON.parse(decodeURIComponent(raw)) as { wolf: string; presence: string; error: string }[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ wolf: "alpha", presence: "online" });
    expect(list[0]!.error).toMatch(/^bad list answer: /);
  });

  it("caps the unavailable header at 50 wolves", async () => {
    const names = Array.from({ length: 60 }, (_, i) => `w${String(i).padStart(2, "0")}`);
    await machine("box", names, garbled("nope"));
    const r = await get("/v1/threads");
    expect(r.status).toBe(200);
    const list = JSON.parse(decodeURIComponent(r.headers.get("x-wolfpack-unavailable")!)) as { wolf: string }[];
    expect(list).toHaveLength(50);
    expect(list.map((e) => e.wolf)).toEqual(names.slice(0, 50));
  });

  it("a worker error answer with an over-size chunk is cut off with a 502 engine_error envelope, not buffered", async () => {
    await machine("box", ["alpha"], (m, r) => {
      m.send({ t: "res", id: r.id, status: 500, headers: { "content-type": "application/json" } });
      m.send({ t: "chunk", id: r.id, seq: 0, enc: "utf8", data: "x".repeat(LINK_RELAY_CHUNK_BYTES + 1) });
    });
    const r = await get("/v1/threads/alpha%2Fhome");
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ error: { code: "engine_error", message: "worker sent an oversized chunk" } });
  });

  it("an unauthenticated request and an unknown /v1 path both answer the v1 envelope", async () => {
    const noAuth = await get("/v1/threads", {});
    expect(noAuth.status).toBe(401);
    expect(await noAuth.json()).toMatchObject({ error: { code: "unauthenticated", requestId: expect.any(String) } });
    const unknown = await get("/v1/no-such-route");
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: { code: "not_found", requestId: expect.any(String) } });
  });
});

describe("hub ask session relay", () => {
  const base = "/v1/threads/alpha%2Fhome/cards/call1";
  const send = (path: string, body: unknown, method = "PUT") =>
    fetch(`${hub.url}${path}`, { method, headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify(body) });

  it("keeps page drafts and the note on the machine, reads the ask session back and submits it", async () => {
    // A stand-in wolfd that holds the session the way wolfd does: per-page answers, a note, the page on screen and the furthest page reached.
    const card = {
      callId: "call1",
      threadId: "alpha/home",
      card: { tool: "ask", fields: [{ id: "q1", kind: "free", label: "Name?" }] },
      raisedAt: "2026-12-03T10:00:00.000Z",
      pageIndex: 0,
      reached: 0,
      pageAnswers: {} as Record<string, unknown>,
    };
    let note: unknown;
    const m = await machine("box", ["alpha"], (mm, r) => {
      const body = r.body ? JSON.parse(Buffer.from(r.body, "base64").toString()) : {};
      const draft = /\/pages\/(\d+)\/draft$/.exec(r.path);
      if (draft) {
        Object.assign(card.pageAnswers, body.answers);
        card.pageIndex = body.goto ?? Number(draft[1]) + 1;
        card.reached = Math.max(card.reached, card.pageIndex);
        return json(mm, r, 200, { accepted: true });
      }
      if (r.path.endsWith("/note")) {
        note = body;
        return json(mm, r, 200, { accepted: true });
      }
      if (r.path.endsWith("/submit")) return json(mm, r, 200, { disposition: "started", threadId: "alpha/home", turnId: "t1" });
      json(mm, r, 200, { ...card, ...(note ? { note } : {}) });
    });
    expect((await send(`${base}/pages/0/draft`, { answers: { q1: { value: "a" } } })).status).toBe(200);
    expect((await send(`${base}/pages/1/draft`, { answers: { q2: { value: "b" } }, goto: 1 })).status).toBe(200);
    expect((await send(`${base}/note`, { text: "see me" })).status).toBe(200);
    const read = await get(base);
    expect(read.status).toBe(200);
    const session = await read.json();
    expect(findV1Route("GET", "/v1/threads/:id/cards/:callId")!.response!.safeParse(session).success).toBe(true);
    expect(session).toMatchObject({
      callId: "call1",
      pageIndex: 1,
      reached: 1,
      pageAnswers: { q1: { value: "a" }, q2: { value: "b" } },
      note: { text: "see me" },
    });
    expect((await send(`${base}/submit`, { stepsKey: "k" }, "POST")).status).toBe(200);
    expect(m.reqs().map((q) => `${q.method} ${q.path}`)).toEqual([
      `PUT ${base}/pages/0/draft`,
      `PUT ${base}/pages/1/draft`,
      `PUT ${base}/note`,
      `GET ${base}`,
      `POST ${base}/submit`,
    ]);
  });

  it("answers 400 for a body with an unknown field, and the machine never sees the request", async () => {
    const m = await machine("box", ["alpha"], (mm, r) => json(mm, r, 200, { accepted: true }));
    const bad: [string, unknown, string][] = [
      [`${base}/pages/0/draft`, { answers: {}, bogus: 1 }, "PUT"],
      [`${base}/note`, { text: "x", extra: true }, "PUT"],
      [`${base}/submit`, { nope: 1 }, "POST"],
      [`${base}/submit`, { note: { text: "x", extra: true } }, "POST"],
      [`${base}/questions/q1/text`, { text: "x", nope: 1 }, "POST"],
    ];
    for (const [path, body, method] of bad) {
      const r = await send(path, body, method);
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: { code: string } }).error.code).toBe("invalid_request");
    }
    expect(m.reqs()).toEqual([]);
  });

  it("answers 503 machine_offline for a draft when the wolf's machine is offline", async () => {
    const m = await machine("box", ["alpha"]);
    m.ws.terminate();
    await sleep(150);
    const r = await send(`${base}/pages/0/draft`, { answers: {} });
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("machine_offline");
  });
});

describe("hub attachment streaming", () => {
  const AT = "/v1/threads/alpha%2Fhome/attachments";
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  /** A machine that (when its hello says relayBody) takes a streamed body and answers `201 {bytes, sha}` once the body ends. */
  async function sink(hello: Record<string, unknown> = { relayBody: true }) {
    const bodies = new Map<string, Buffer[]>();
    const sizes: number[] = [];
    const m = await machine(
      "box",
      ["alpha"],
      (mm, r) => {
        if (r.streamBody) bodies.set(r.id, []);
        else if (r.method === "POST") json(mm, r, 201, { bytes: Buffer.from(r.body ?? "", "base64").length, legacy: true });
      },
      hello,
    );
    m.ws.on("message", (d) => {
      const f = parseLinkFrame(d.toString());
      if (!f.ok) return;
      if (f.frame.t === "chunk" && bodies.has(f.frame.id)) {
        const b = Buffer.from(f.frame.data, "base64");
        sizes.push(b.length);
        bodies.get(f.frame.id)!.push(b);
      }
      if (f.frame.t === "end" && bodies.has(f.frame.id)) {
        const all = Buffer.concat(bodies.get(f.frame.id)!);
        json(m, { id: f.frame.id } as Req, 201, { bytes: all.length, sha: sha(all) });
      }
    });
    return { m, sizes };
  }
  const post = (body: Buffer, headers: Record<string, string> = {}) =>
    fetch(hub.url + AT, {
      method: "POST",
      headers: { ...OP, "Content-Type": "image/png", "X-Attachment-Name": "a.png", ...headers },
      body: new Uint8Array(body),
    });
  const restart = async (t: Partial<ThreadRelaySettings>) => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
    await start(t);
  };

  it("refuses an over-limit upload from its Content-Length before the machine receives any req", async () => {
    await restart({ attachmentMaxBytes: 1000 });
    const { m } = await sink();
    const r = await post(Buffer.alloc(2000, 1));
    expect(r.status).toBe(413);
    expect(await r.json()).toMatchObject({ error: { code: "too_large" } });
    expect(m.reqs()).toHaveLength(0);
  });

  it("cuts an over-limit chunked upload mid-stream: the machine gets cancel and the client gets 413", async () => {
    await restart({ attachmentMaxBytes: 1000 });
    const { m } = await sink();
    const status = await new Promise<number>((resolve, reject) => {
      const rq = httpRequest(
        hub.url + AT,
        { method: "POST", headers: { ...OP, "Content-Type": "image/png", "Transfer-Encoding": "chunked" } },
        (res) => (res.resume(), resolve(res.statusCode ?? 0)),
      );
      rq.on("error", () => {});
      void (async () => {
        for (let i = 0; i < 20 && !rq.destroyed; i++) {
          rq.write(Buffer.alloc(400, 2));
          await sleep(20);
        }
        rq.end();
      })();
      setTimeout(() => reject(new Error("no answer")), 4000);
    });
    expect(status).toBe(413);
    await eventually(() => m.frames.some((f) => f.t === "cancel"), "cancel");
    expect(m.reqs()[0]?.streamBody).toBe(true);
  });

  it("streams a 3 MiB upload through in bounded chunk frames and the machine receives it intact", async () => {
    const { m, sizes } = await sink();
    const body = Buffer.alloc(3 * 1024 * 1024);
    for (let i = 0; i < body.length; i++) body[i] = (i * 31 + 7) & 255;
    const r = await post(body);
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ bytes: body.length, sha: sha(body) });
    const req = m.reqs()[0]!;
    expect(req.streamBody).toBe(true);
    expect(req.body).toBeUndefined();
    expect(req.contentLength).toBe(body.length);
    // never one frame holding the file
    expect(Math.max(...sizes)).toBeLessThanOrEqual(LINK_RELAY_CHUNK_BYTES);
  });

  it("a client that stalls mid-upload gets 408 request_timeout (not the machine's 504) and the machine is told to cancel", async () => {
    await restart({ headTimeoutMs: 150, uploadIdleMs: 500 });
    const { m } = await sink();
    const rq = httpRequest(hub.url + AT, { method: "POST", headers: { ...OP, "Content-Type": "image/png", "Transfer-Encoding": "chunked" } });
    rq.on("error", () => {});
    const answer = new Promise<{ status: number; body: string }>((resolve) =>
      rq.on("response", (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      }),
    );
    rq.write(Buffer.alloc(100, 1)); // then silence for longer than headTimeoutMs
    const got = await answer;
    expect(got.status).toBe(408);
    expect(JSON.parse(got.body)).toMatchObject({ error: { code: "request_timeout" } });
    await eventually(() => m.frames.some((f) => f.t === "cancel"), "cancel");
    rq.destroy();
  });

  it("a machine that paused the upload for longer than headTimeoutMs is not timed out: the upload completes after resume", async () => {
    await restart({ headTimeoutMs: 150 });
    const m = await machine(
      "box",
      ["alpha"],
      (mm, r) => {
        mm.send({ t: "pause", id: r.id });
        setTimeout(() => mm.send({ t: "resume", id: r.id }), 500);
      },
      { relayBody: true },
    );
    m.ws.on("message", (d) => {
      const f = parseLinkFrame(d.toString());
      if (f.ok && f.frame.t === "end") json(m, { id: f.frame.id } as Req, 201, { ok: true });
    });
    const r = await post(Buffer.alloc(3 * 1024 * 1024, 4)); // big enough that the body is still unread when the pause lands
    expect(r.status).toBe(201);
  });

  it("holds at most maxUploads streamed uploads at once; the next gets 503 busy", async () => {
    await restart({ maxUploads: 1 });
    const { m } = await sink();
    const first = httpRequest(hub.url + AT, { method: "POST", headers: { ...OP, "Content-Type": "image/png", "Transfer-Encoding": "chunked" } });
    first.on("error", () => {});
    first.write(Buffer.alloc(10, 1)); // stays open
    await eventually(() => m.reqs().length === 1, "first upload reached the machine");
    const second = await post(Buffer.alloc(10, 2));
    expect(second.status).toBe(409); // v1 busy is 409
    expect(await second.json()).toMatchObject({ error: { code: "busy" } });
    first.destroy();
  });

  it("an older machine (no relayBody) still takes a small upload whole; one over the 2 MiB relay body cap is refused 503 without a req", async () => {
    const { m } = await sink({});
    const small = await post(Buffer.alloc(1000, 3));
    expect(small.status).toBe(201);
    expect(await small.json()).toEqual({ bytes: 1000, legacy: true });
    const big = await post(Buffer.alloc(3 * 1024 * 1024, 3));
    expect(big.status).toBe(503);
    expect(await big.json()).toMatchObject({ error: { code: "machine_offline" } });
    expect(m.reqs().filter((q) => q.streamBody)).toHaveLength(0);
  });

  it("relays the machine's refusal of another thread's attachment id as 404", async () => {
    await machine("box", ["alpha"], (m, r) => json(m, r, 404, { code: "not_found", message: "no such attachment", retryable: false }));
    const r = await get(`${AT}/aaaaaaaaaaaaaaaa`);
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ error: { code: "not_found" } });
  });

  it("streams a 3 MiB download past the 2 MiB request cap, intact, with no path in the headers", async () => {
    const body = Buffer.alloc(3 * 1024 * 1024, 5);
    await machine("box", ["alpha"], (m, r) => {
      m.send({ t: "res", id: r.id, status: 200, headers: { "content-type": "image/png", "x-content-type-options": "nosniff" } });
      for (let i = 0, s = 0; i < body.length; i += 256 * 1024)
        m.send({ t: "chunk", id: r.id, seq: s++, enc: "b64", data: body.subarray(i, i + 256 * 1024).toString("base64") });
      m.send({ t: "end", id: r.id });
    });
    const r = await get(`${AT}/aaaaaaaaaaaaaaaa`);
    expect(r.status).toBe(200);
    expect(sha(Buffer.from(await r.arrayBuffer()))).toBe(sha(body));
    expect([...r.headers.values()].join("\n")).not.toMatch(/\/Users|\/tmp|\.wolfpack/);
  });
});

describe("hub v1 writes relayed to a machine", () => {
  const post = (path: string, body: unknown) =>
    fetch(`${hub.url}${path}`, { method: "POST", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify(body) });

  it("submit takes the thread id from the encoded path, so the tracer body without `threadId` is accepted and relayed unchanged", async () => {
    const m = await machine("box", ["wolf2"], (mm, r) => json(mm, r, 200, { messageId: "m1", disposition: "started" }));
    const r = await post("/v1/threads/wolf2%2Fhome/submit", { input: "ping", whenBusy: "reject" });
    expect(r.status).toBe(200);
    const q = m.reqs().at(-1)!;
    expect(q.path).toBe("/v1/threads/wolf2%2Fhome/submit");
    expect(JSON.parse(Buffer.from(q.body ?? "", "base64").toString())).toEqual({ input: "ping", whenBusy: "reject" });
  });

  it("POST /v1/threads takes the wolf from the body, so the machine is asked by ?wolf= and never sees `wolf` in the body", async () => {
    const m = await machine("box", ["alpha", "beta"], (mm, r) => json(mm, r, 201, { id: "beta/home", wolf: "beta", kind: "home", title: "Home" }));
    const r = await post("/v1/threads", { kind: "home", wolf: "beta" });
    expect(r.status).toBe(201);
    const q = m.reqs().at(-1)!;
    expect(new URL(q.path, "http://x").searchParams.get("wolf")).toBe("beta");
    expect(Buffer.from(q.body ?? "", "base64").toString()).not.toContain("wolf");
    expect((await post("/v1/threads", { kind: "home" })).status).toBe(400); // no wolf named: refused here, nothing relayed
    expect(m.reqs()).toHaveLength(1);
  });

  it("a body with an unknown field is 400 even when the machine is offline, and a submit of 1.5 MB still reaches the machine while one over the relay cap is refused", async () => {
    expect((await post("/v1/threads/alpha%2Fhome/submit", { threadId: "alpha/home", input: "x", whenBusy: "followUp", bogus: 1 })).status).toBe(400);
    const m = await machine("box", ["alpha"], (mm, r) => json(mm, r, 200, { messageId: "m1", disposition: "started" }));
    const r = await post("/v1/threads/alpha%2Fhome/submit", { threadId: "alpha/home", input: "x".repeat(1_500_000), whenBusy: "followUp" });
    expect(r.status).toBe(200);
    expect(m.reqs()).toHaveLength(1);
    const over = await post("/v1/threads/alpha%2Fhome/submit", { threadId: "alpha/home", input: "x".repeat(LINK_RELAY_MAX_BODY + 10), whenBusy: "followUp" });
    expect(over.status).toBeGreaterThanOrEqual(400);
    expect(over.status).toBeLessThan(500);
    expect(m.reqs()).toHaveLength(1);
  });

  it("a skill write reaches the wolf's machine with its If-Match or If-None-Match", async () => {
    const m = await machine("box", ["alpha"], (mm, r) => json(mm, r, 200, {}));
    for (const tag of [{ "If-None-Match": "*" }, { "If-Match": "h1" }]) {
      await fetch(`${hub.url}/v1/wolves/alpha/skills/notes`, {
        method: "PUT",
        headers: { ...OP, "Content-Type": "application/json", ...tag },
        body: JSON.stringify({ text: "t" }),
      });
    }
    expect(m.reqs().map((q) => [q.headers["if-none-match"], q.headers["if-match"]])).toEqual([
      ["*", undefined],
      [undefined, "h1"],
    ]);
  });

  it("the memory status and topics reads reach the wolf's machine at the older paths, keeping the query", async () => {
    const m = await machine("box", ["alpha"], (mm, r) => json(mm, r, 200, {}));
    await get("/v1/wolves/alpha/memory/status");
    await get("/v1/wolves/alpha/memory/topics?limit=2");
    expect(m.reqs().map((q) => q.path)).toEqual(["/v1/wolves/alpha/memory", "/v1/wolves/alpha/memory/session-topics?limit=2"]);
  });

  it("the memory tree reads reach the wolf's machine at their own paths, answer the wolf's shape, and refuse a worker token", async () => {
    const tree = {
      features: [
        {
          id: "work-wolfpack-F1",
          title: "F",
          stage: "building",
          own: { pending: 1, archived: 0 },
          tasks: [{ id: "work-wolfpack-T1", title: "T", pending: 2, archived: 1 }],
        },
      ],
      other: [],
      den: { pending: 3, archived: 4 },
    };
    const node = {
      id: "work-wolfpack-T1",
      pending: [{ id: "o1", content: "c" }],
      archived: [{ id: "o2", content: "d", at: "2026-12-01T00:00:00.000Z", outcome: "promoted", target: "topic" }],
      truncated: false,
    };
    const m = await machine("box", ["alpha"], (mm, r) => json(mm, r, 200, r.path.startsWith("/v1/wolves/alpha/memory/tree/") ? node : tree));
    const t = await get("/v1/wolves/alpha/memory/tree");
    const n = await get(`/v1/wolves/alpha/memory/tree/${encodeURIComponent("work-wolfpack-T1")}?limit=5`);
    expect(t.status).toBe(200);
    expect(n.status).toBe(200);
    expect(findV1Route("GET", "/v1/wolves/:name/memory/tree")!.response!.safeParse(await t.json()).success).toBe(true);
    expect(findV1Route("GET", "/v1/wolves/:name/memory/tree/:workId")!.response!.safeParse(await n.json()).success).toBe(true);
    expect(m.reqs().map((q) => q.path)).toEqual(["/v1/wolves/alpha/memory/tree", "/v1/wolves/alpha/memory/tree/work-wolfpack-T1?limit=5"]);
    const before = m.reqs().length;
    const denied = await get("/v1/wolves/alpha/memory/tree", { Authorization: `Bearer ${mint("worker", "box")}` });
    expect(denied.status).toBe(403);
    expect(m.reqs()).toHaveLength(before);
  });

  it("the memory settings view carries the pack's budget for the wolf (wolfd has no pack.yaml); mode none reads as no budget", async () => {
    const view = { etag: "abc", observe: { value: true }, budget: { value: null, source: "pack" } };
    const m = await machine("box", ["alpha"], (mm, r) => {
      mm.send({ t: "res", id: r.id, status: 200, headers: { "content-type": "application/json", etag: '"abc"' } });
      mm.send({ t: "chunk", id: r.id, seq: 0, enc: "b64", data: enc(view) });
      mm.send({ t: "end", id: r.id });
    });
    const none = await get("/v1/wolves/alpha/memory/settings");
    expect(none.headers.get("etag")).toBe('"abc"'); // the If-Match source survives the overlay
    expect(((await none.json()) as { budget: unknown }).budget).toEqual({ value: null, source: "pack" });
    const etag = (await get("/v1/wolves/alpha")).headers.get("etag")!;
    const set = await fetch(`${hub.url}/v1/wolves/alpha`, {
      method: "PATCH",
      headers: { ...OP, "Content-Type": "application/json", "If-Match": etag },
      body: JSON.stringify({ budget: { mode: "soft", perDay: 5 } }),
    });
    expect(set.status).toBe(200);
    const read = await get("/v1/wolves/alpha/memory/settings");
    expect(await read.json()).toEqual({ ...view, budget: { value: { mode: "soft", perDay: 5 }, source: "pack" } });
    const patched = await fetch(`${hub.url}/v1/wolves/alpha/memory/settings`, {
      method: "PATCH",
      headers: { ...OP, "Content-Type": "application/json", "If-Match": '"abc"' },
      body: JSON.stringify({ observe: false }),
    });
    expect(((await patched.json()) as { budget: unknown }).budget).toEqual({ value: { mode: "soft", perDay: 5 }, source: "pack" });
    expect(m.reqs().map((q) => `${q.method} ${q.path}`)).toEqual([
      "GET /v1/wolves/alpha/memory/settings",
      "GET /v1/wolves/alpha/memory/settings",
      "PATCH /v1/wolves/alpha/memory/settings",
    ]);
  });
});
