/** F15 thread relay at the hub: /v1/threads routes reach the owning machine over a real WebSocket link; a fake machine answers with link frames. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { connect } from "node:net";
import { LINK_PROTOCOL_VERSION, parseLinkFrame, type LinkFrame, type ThreadRelaySettings } from "@wolfpack/protocol";
import { createTokenStore } from "./auth.js";
import { createHubServer, type HubServer } from "./server.js";
import { OP, seedTokens } from "./testing/tokens.js";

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
async function eventually(cond: () => unknown, what: string) {
  const end = Date.now() + 4000;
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
async function machine(hostId: string, wolves: string[], onReq: (m: Machine, r: Req) => void = () => {}) {
  const r = await fetch(`${hub.url}/v1/registry/wolves`, { method: "POST", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify({ name: wolves[0], domains: [] }) });
  if (!r.ok && r.status !== 409) throw new Error(`register: ${r.status}`);
  for (const w of wolves.slice(1)) await fetch(`${hub.url}/v1/registry/wolves`, { method: "POST", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify({ name: w, domains: [] }) });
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
  m.send({ t: "hello", v: LINK_PROTOCOL_VERSION, hostId, laptop: false, wolves: wolves.map((name) => ({ name, domains: [] })), kbRevisions: {} });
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
    await eventually(() => m.frames.some((f) => f.t === "cancel"), "cancel");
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
    const emit = (n: number, pad = 0) => {
      const r = m.reqs()[m.reqs().length - 1];
      sseChunk(m, r, ++seq, ev(`b1:${n}`, { type: "text-delta", id: n, text: "x".repeat(pad) }));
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
    await sleep(50);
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
    for (let n = 1; n <= total; n++) {
      emit(n, 30_000);
      if (n % 10 === 0) await sleep(5);
    }
    await eventually(() => ids(healthy.text).length === total, "healthy client got all frames");
    let got = "";
    let closed = false;
    sock.on("data", (d) => (got += d.toString()));
    sock.on("close", () => (closed = true));
    sock.resume();
    await eventually(() => closed, "stalled client closed");
    const complete = got.split("\n\n").slice(0, -1).join("\n\n");
    const seen = ids(complete);
    expect(seen.length).toBeLessThan(total);
    const last = seen[seen.length - 1] ?? "b1:0";
    const resumed = await open({ "Last-Event-ID": last });
    const rest = Array.from({ length: total - Number(last.split(":")[1]) }, (_, i) => `b1:${Number(last.split(":")[1]) + 1 + i}`);
    await eventually(() => ids(resumed.text).length === rest.length, "resumed frames");
    expect(ids(resumed.text)).toEqual(rest);
    healthy.close();
    resumed.close();
  }, 20_000);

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
    await fetch(`${hub.url}/v1/registry/wolves`, { method: "POST", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify({ name: "ranger", domains: [] }) });
    const t0 = Date.now();
    const r = await get("/v1/threads/ranger%2Fhome");
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: "engine_error", retryable: true, details: { presence: "offline" } });
  });

  it("a machine that never answers gives 504 machine_timeout and gets a cancel", async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
    await start({ headTimeoutMs: 150 });
    const m = await machine("box", ["alpha"]);
    const r = await get("/v1/threads/alpha%2Fhome");
    expect(r.status).toBe(504);
    expect(await r.json()).toMatchObject({ code: "machine_timeout", retryable: true });
    await eventually(() => m.frames.some((f) => f.t === "cancel"), "cancel");
  });

  it("a worker token cannot reach the thread relay", async () => {
    await machine("box", ["alpha"], (m, r) => json(m, r, 200, {}));
    expect((await get("/v1/threads/alpha%2Fhome", { Authorization: `Bearer ${mint("worker", "box")}` })).status).toBe(403);
  });

  it("the cross-wolf list merges the wolves of online hosts and reports the wolves of an offline host", async () => {
    await machine("box", ["alpha"], (m, r) => json(m, r, 200, { threads: [{ id: "alpha/home", wolf: "alpha", kind: "home", title: "Home" }] }));
    const gone = await machine("den", ["ranger"]);
    gone.ws.close();
    await eventually(() => gone.ws.readyState === WebSocket.CLOSED, "closed");
    await sleep(100);
    const r = await get("/v1/threads");
    expect(r.status).toBe(200);
    const body = (await r.json()) as { threads: { id: string }[]; unavailable: { wolf: string; presence: string }[] };
    expect(body.threads.map((t) => t.id)).toEqual(["alpha/home"]);
    expect(body.unavailable).toEqual([{ wolf: "ranger", presence: "offline" }]);
  });
});
