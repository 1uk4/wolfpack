/** Workspace API relay (work-wolfpack-RjZ5hXG): the hub tunnels tree/changes/diff/file/events to the machine hosting the wolf; a fake machine answers over a real link. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, parseLinkFrame, type LinkFrame } from "@wolfpack/protocol";
import { createTokenStore } from "../auth/auth.js";
import { createHubServer, type HubServer } from "../../server.js";
import { OP, seedTokens } from "../../testing/tokens.js";

type Req = Extract<LinkFrame, { t: "req" }>;
let dir = "";
let hub: HubServer;
let store: ReturnType<typeof createTokenStore>;
const open: WebSocket[] = [];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-wsrelay-"));
  seedTokens(dir);
  hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30 });
  store = createTokenStore(dir);
});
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
const mintWorker = (hostId: string) => {
  const { code } = store.mintPairingCode({ kind: "worker", hostId });
  return store.redeem(code, "t", "worker", hostId).token;
};
const get = (path: string, headers: Record<string, string> = OP) => fetch(`${hub.url}${path}`, { headers });
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");

async function machine(hostId: string, wolf: string, onReq: (m: Machine, r: Req) => void) {
  const pack = await fetch(`${hub.url}/v1/pack`, { headers: OP });
  const ifMatch = pack.status === 404 ? {} : { "If-Match": pack.headers.get("etag") ?? "" };
  const r = await fetch(`${hub.url}/v1/wolves`, {
    method: "POST",
    headers: { ...OP, ...ifMatch, "Content-Type": "application/json" },
    body: JSON.stringify({ name: wolf }),
  });
  if (!r.ok && r.status !== 409) throw new Error(`register: ${r.status}`);
  const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: `Bearer ${mintWorker(hostId)}` } });
  open.push(ws);
  const frames: LinkFrame[] = [];
  const m: Machine = { ws, frames, send: (f) => ws.send(JSON.stringify(f)), reqs: () => frames.filter((f): f is Req => f.t === "req") };
  ws.on("message", (d) => {
    const p = parseLinkFrame(d.toString());
    if (!p.ok) return;
    frames.push(p.frame);
    if (p.frame.t === "req") onReq(m, p.frame);
  });
  await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  m.send({ t: "hello", v: LINK_PROTOCOL_VERSION, hostId, laptop: false, wolves: [{ name: wolf, domains: [] }], kbRevisions: {} });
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

describe("hub workspace relay", () => {
  it("relays tree, diff, file and thread changes to the machine that hosts the wolf, query intact", async () => {
    const m = await machine("box", "alpha", (mm, r) => json(mm, r, 200, { path: r.path }));
    const tree = await (await get("/v1/wolves/alpha/workspace/tree?root=%2Fw")).json();
    const file = await (await get("/v1/wolves/alpha/workspace/file?root=%2Fw&path=a.ts")).json();
    const diff = await (await get("/v1/wolves/alpha/workspace/diff?root=%2Fw")).json();
    const changes = await (await get("/v1/threads/alpha%2Fhome/changes")).json();
    expect((tree as { path: string }).path).toContain("/workspace/tree?root=%2Fw");
    expect((file as { path: string }).path).toContain("path=a.ts");
    expect((diff as { path: string }).path).toContain("/workspace/diff");
    expect((changes as { path: string }).path).toMatch(/\/changes/);
    expect(m.reqs()).toHaveLength(4);
  });

  it("answers 503 machine_offline when the hosting machine is not connected", async () => {
    const m = await machine("box", "alpha", (mm, r) => json(mm, r, 200, {}));
    m.ws.close();
    await sleep(150);
    const r = await get("/v1/wolves/alpha/workspace/tree?root=%2Fw");
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: { code: "machine_offline" } });
  });

  it("refuses a wolf-scoped token on file and diff, and any worker token on tree", async () => {
    await machine("box", "alpha", (mm, r) => json(mm, r, 200, {}));
    const { code } = store.mintPairingCode({ kind: "worker", hostId: "box", scope: "wolf:alpha@box" });
    const wolfAuth = { Authorization: `Bearer ${store.redeem(code, "t", "worker", "box").token}` };
    expect((await get("/v1/wolves/alpha/workspace/file?root=%2Fw&path=a", wolfAuth)).status).toBe(403);
    expect((await get("/v1/wolves/alpha/workspace/diff?root=%2Fw", wolfAuth)).status).toBe(403);
    expect((await get("/v1/wolves/alpha/workspace/tree?root=%2Fw", { Authorization: `Bearer ${mintWorker("box")}` })).status).toBe(403);
  });

  it("passes SSE events and keepalives through, cancels upstream when the client leaves, and ends the client when the machine ends", async () => {
    let streamReq: Req | undefined;
    const m = await machine("box", "alpha", (mm, r) => {
      streamReq = r;
      mm.send({ t: "res", id: r.id, status: 200, headers: { "content-type": "text/event-stream" } });
      mm.send({ t: "chunk", id: r.id, seq: 0, enc: "utf8", data: `id: b:1\ndata: {"type":"resync"}\n\n` });
      mm.send({ t: "chunk", id: r.id, seq: 1, enc: "utf8", data: `: keepalive\n\n` });
    });
    const ac = new AbortController();
    const res = await fetch(`${hub.url}/v1/wolves/alpha/workspace/events`, { headers: OP, signal: ac.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    let got = "";
    while (!got.includes("keepalive")) got += new TextDecoder().decode((await reader.read()).value);
    expect(got).toContain(`id: b:1\ndata: {"type":"resync"}`);
    ac.abort();
    await eventually(() => m.frames.some((f) => f.t === "cancel" && f.id === streamReq!.id), "upstream cancel");

    // Second stream: the machine ends it, the client sees the end.
    streamReq = undefined;
    const res2 = await fetch(`${hub.url}/v1/wolves/alpha/workspace/events`, { headers: OP });
    const r2 = res2.body!.getReader();
    await r2.read();
    m.send({ t: "end", id: streamReq!.id });
    let done = false;
    for (let i = 0; i < 10 && !done; i++) done = (await r2.read()).done;
    expect(done).toBe(true);
  });
});
