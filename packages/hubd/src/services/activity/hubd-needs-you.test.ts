/** GET /v1/needs-you and the needs-you.changed event at the hub (decision 0072): real link, fake machines answering relayed reads. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, NeedsYouSchema, parseLinkFrame, type LinkFrame } from "@wolfpack/protocol";
import { createTokenStore } from "../auth/auth.js";
import { createHubServer, type HubServer } from "../../server.js";
import { OP, registerWolfOnHost, seedTokens } from "../../testing/tokens.js";
import { packSeeder } from "../../testing/pack-seed.js";

type Req = Extract<LinkFrame, { t: "req" }>;
let dir = "";
let hub: HubServer;
let store: ReturnType<typeof createTokenStore>;
const open: WebSocket[] = [];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-needs-you-"));
  seedTokens(dir);
  hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30, threadRelay: { headTimeoutMs: 250 } });
  store = createTokenStore(dir);
});
afterEach(async () => {
  for (const w of open.splice(0)) w.terminate();
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mintWorker = (hostId: string) => store.redeem(store.mintPairingCode({ kind: "worker", hostId }).code, "t", "worker", hostId).token;
const get = (path: string, headers: Record<string, string> = OP) => fetch(`${hub.url}${path}`, { headers });
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");

/** A fake machine hosting `wolf`: `answer` returns the body for each relayed path, or undefined to stay silent. */
async function machine(hostId: string, wolf: string, answer: (path: string) => unknown) {
  await packSeeder(hub.url, OP).wolf(wolf, { domains: [] });
  const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: `Bearer ${mintWorker(hostId)}` } });
  open.push(ws);
  let welcomed = false;
  ws.on("message", (d) => {
    const p = parseLinkFrame(d.toString());
    if (!p.ok) return;
    if (p.frame.t === "welcome") welcomed = true;
    if (p.frame.t !== "req") return;
    const r = p.frame as Req;
    const body = answer(r.path);
    if (body === undefined) return;
    ws.send(JSON.stringify({ t: "res", id: r.id, status: 200, headers: { "content-type": "application/json" } }));
    ws.send(JSON.stringify({ t: "chunk", id: r.id, seq: 0, enc: "b64", data: enc(body) }));
    ws.send(JSON.stringify({ t: "end", id: r.id }));
  });
  await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  ws.send(JSON.stringify({ t: "hello", v: LINK_PROTOCOL_VERSION, hostId, laptop: false, wolves: [{ name: wolf, domains: [] }], kbRevisions: {} }));
  for (let i = 0; i < 400 && !welcomed; i++) await sleep(10);
}
const cardBody = (wolf: string, callId: string) => ({
  cards: [
    {
      callId,
      threadId: `${wolf}/home`,
      raisedAt: "2026-12-01T10:00:00.000Z",
      card: { tool: "ask", title: `${wolf} asks`, fields: [{ id: "q", kind: "text", label: "Q" }] },
    },
  ],
});

describe("GET /v1/needs-you", () => {
  it("lists the cards of the wolves that answer and names a wolf that stays silent in stale", async () => {
    await machine("h-alpha", "alpha", (p) =>
      p.endsWith("/cards") ? cardBody("alpha", "c1") : { threads: [{ id: "alpha/home", wolf: "alpha", kind: "home", title: "Home" }] },
    );
    await machine("h-beta", "beta", () => undefined);
    const res = await get("/v1/needs-you");
    expect(res.status).toBe(200);
    const body = NeedsYouSchema.parse(await res.json());
    expect(body.items.map((i) => i.key)).toEqual(["card:alpha:alpha/home:c1"]);
    expect(body.items[0]).toMatchObject({ headline: "alpha asks", threadTitle: "Home" });
    expect(body.stale).toEqual(["beta"]);
    expect(body.counts).toEqual({ total: 1, card: 1, approval: 0, conflict: 0, loop: 0 });
  });

  it("leaves out a card whose thread is closed and keeps one on an open thread, counts matching", async () => {
    const card = (callId: string, threadId: string) => ({
      callId,
      threadId,
      raisedAt: "2026-12-01T10:00:00.000Z",
      card: { tool: "ask", title: callId, fields: [{ id: "q", kind: "text", label: "Q" }] },
    });
    const body = { cards: [card("c1", "alpha/old"), card("c2", "alpha/live")] };
    const threads = [
      { id: "alpha/old", wolf: "alpha", kind: "feature", title: "Old", closed: true },
      { id: "alpha/live", wolf: "alpha", kind: "feature", title: "Live", closed: false },
    ];
    await machine("h-alpha", "alpha", (p) => (p.endsWith("/cards") ? body : { threads }));
    const res = NeedsYouSchema.parse(await (await get("/v1/needs-you")).json());
    expect(res.items.map((i) => i.key)).toEqual(["card:alpha:alpha/live:c2"]);
    expect(res.counts).toEqual({ total: 1, card: 1, approval: 0, conflict: 0, loop: 0 });
  });

  it("reads a wolf's thread list in the v1 {items,next} page too: a closed thread's card is left out, an open one's titled", async () => {
    const card = (callId: string, threadId: string) => ({
      callId,
      threadId,
      raisedAt: "2026-12-01T10:00:00.000Z",
      card: { tool: "ask", title: callId, fields: [{ id: "q", kind: "text", label: "Q" }] },
    });
    const items = [
      { id: "alpha/old", wolf: "alpha", kind: "feature", title: "Old", closed: true },
      { id: "alpha/live", wolf: "alpha", kind: "feature", title: "Live", closed: false },
    ];
    await machine("h-alpha", "alpha", (p) => (p.endsWith("/cards") ? { cards: [card("c1", "alpha/old"), card("c2", "alpha/live")] } : { items, next: null }));
    const res = NeedsYouSchema.parse(await (await get("/v1/needs-you")).json());
    expect(res.items.map((i) => i.key)).toEqual(["card:alpha:alpha/live:c2"]);
    expect(res.items[0]).toMatchObject({ threadTitle: "Live" });
  });

  it("keeps a card asked in the owner's chat with a finished loop run", async () => {
    const id = "alpha/loop-work-wolfpack-loop0001-r1";
    await machine("h-alpha", "alpha", (p) =>
      p.endsWith("/cards")
        ? { cards: [{ ...cardBody("alpha", "c1").cards[0], threadId: id }] }
        : { threads: [{ id, wolf: "alpha", kind: "loop", title: "Nightly", closed: true }] },
    );
    const res = NeedsYouSchema.parse(await (await get("/v1/needs-you")).json());
    expect(res.items).toMatchObject([{ kind: "card", threadId: id, callId: "c1" }]);
  });

  it("names the wolf in every read, so a machine hosting several wolves can answer", async () => {
    await machine("h-alpha", "alpha", (p) =>
      p.endsWith("/cards") ? cardBody("alpha", "c1") : new URLSearchParams(p.split("?")[1]).get("wolf") === "alpha" ? { threads: [] } : undefined,
    );
    const res = NeedsYouSchema.parse(await (await get("/v1/needs-you")).json());
    expect(res.stale ?? []).toEqual([]);
    expect(res.items.map((i) => i.callId)).toEqual(["c1"]);
  });

  it("shows a machine token only the cards of wolves on its own host", async () => {
    await machine("h-alpha", "alpha", (p) => (p.endsWith("/cards") ? cardBody("alpha", "c1") : { threads: [] }));
    await machine("h-beta", "beta", (p) => (p.endsWith("/cards") ? cardBody("beta", "c9") : { threads: [] }));
    const body = NeedsYouSchema.parse(await (await get("/v1/needs-you", { Authorization: `Bearer ${mintWorker("h-beta")}` })).json());
    expect(body.items.map((i) => i.wolf)).toEqual(["beta"]);
    expect(body.counts.total).toBe(1);
  });

  it("answers in the v1 page shape: `next` is the cursor of the following page, null on the last", async () => {
    const two = {
      cards: ["c1", "c2"].map((callId, i) => ({
        callId,
        threadId: "alpha/home",
        raisedAt: `2026-12-01T10:0${i}:00.000Z`,
        card: { tool: "ask", title: callId, fields: [{ id: "q", kind: "text", label: "Q" }] },
      })),
    };
    await machine("h-alpha", "alpha", (p) => (p.endsWith("/cards") ? two : { threads: [] }));
    const first = NeedsYouSchema.parse(await (await get("/v1/needs-you?limit=1")).json());
    expect(first.items.map((i) => i.headline)).toEqual(["c1"]);
    expect(typeof first.next).toBe("string");
    const second = NeedsYouSchema.parse(await (await get(`/v1/needs-you?limit=1&cursor=${first.next}`)).json());
    expect(second.items.map((i) => i.headline)).toEqual(["c2"]);
    expect(second.next).toBeNull();
  });

  it("shows a wolf token only its own wolf's cards", async () => {
    await machine("h-alpha", "alpha", (p) => (p.endsWith("/cards") ? cardBody("alpha", "c1") : { threads: [] }));
    await machine("h-beta", "beta", (p) => (p.endsWith("/cards") ? cardBody("beta", "c9") : { threads: [] }));
    const alpha = await registerWolfOnHost(hub, OP, "alpha", "h-alpha");
    const body = NeedsYouSchema.parse(await (await get("/v1/needs-you", alpha)).json());
    expect(body.items.map((i) => i.wolf)).toEqual(["alpha"]);
    expect(body.counts.total).toBe(1);
  });

  it("answers a cursor it did not issue with 400 invalid_request", async () => {
    const res = await get("/v1/needs-you?cursor=bogus");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_request");
  });

  it("needs a token", async () => {
    expect((await get("/v1/needs-you", {})).status).toBe(401);
  });
});

describe("needs-you.changed", () => {
  it("is emitted once, payload-less, for a burst of needs-you and answered records (at most one per 500 ms window)", async () => {
    const ctl = new AbortController();
    const res = await fetch(`${hub.url}/v1/events?types=needs-you.changed`, { headers: OP, signal: ctl.signal });
    const reader = res.body!.getReader();
    let text = "";
    void (async () => {
      try {
        for (;;) {
          const r = await reader.read();
          if (r.done) return;
          text += new TextDecoder().decode(r.value);
        }
      } catch {
        /* aborted */
      }
    })();
    const w1 = await registerWolfOnHost(hub, OP, "w1", "h1");
    const ev = (id: string, verb: string) => ({ v: 1, id, pack: "", ts: 1_700_000_000_000, ttlMs: 60_000, actor: { kind: "wolf", wolf: "w1" }, verb });
    await fetch(`${hub.url}/v1/activity`, {
      method: "POST",
      headers: { ...w1, "Content-Type": "application/json" },
      body: JSON.stringify({ v: 1, events: [...Array.from({ length: 10 }, (_, i) => ev(`n${i}`, i % 2 ? "answered" : "needs-you")), ev("e3", "shipped")] }),
    });
    await sleep(900);
    ctl.abort();
    const frames = [...text.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!)).filter((f) => f.type === "needs-you.changed");
    expect(frames).toHaveLength(1);
    expect(frames[0].data).toEqual({});
  });
});
