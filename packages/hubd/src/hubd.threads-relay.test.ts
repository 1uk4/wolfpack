/** F15 thread relay at the hub: /v1/threads routes reach the owning machine over a real WebSocket link; a fake machine answers with link frames. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, parseLinkFrame, type LinkFrame } from "@wolfpack/protocol";
import { createTokenStore } from "./auth.js";
import { createHubServer, type HubServer } from "./server.js";
import { OP, seedTokens } from "./testing/tokens.js";

type Req = Extract<LinkFrame, { t: "req" }>;
let dir = "";
let hub: HubServer;
let store: ReturnType<typeof createTokenStore>;
const open: WebSocket[] = [];

async function start(threadRelay?: { headTimeoutMs?: number }) {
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
