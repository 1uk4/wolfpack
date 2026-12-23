/** Relay behaviours the split must keep: bounded event-loop lag, held uploads, onDown cleanup. Stub link, real HTTP clients. */
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LinkFrame } from "@wolfpack/protocol";
import type { Link } from "../registry/link.js";
import { createRelay } from "./index.js";

const closers: Array<() => void> = [];
afterEach(() => closers.splice(0).forEach((c) => c()));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(names = ["w"]) {
  const sent: LinkFrame[] = [];
  const state = { buffered: 0 };
  const link = {
    presence: () => "online",
    epoch: () => 1,
    relayHeadTimeoutMs: 61_234,
    relayBody: () => true,
    buffered: () => state.buffered,
    sendToHost: (_h: string, f: LinkFrame) => (sent.push(f), true),
  } as unknown as Link;
  const registry = { get: () => ({ host: "h" }), list: () => names.map((name) => ({ name, host: "h" })) } as never;
  const relay = createRelay({ link, registry, log: () => {} });
  const server: Server = createServer((req, res) => {
    const stream = req.url!.endsWith("/stream");
    relay.handleThread(req, res, "w", req.url!, { stream }).catch(() => res.destroy());
  });
  const listening = new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as AddressInfo).port)));
  closers.push(() => (server.closeAllConnections(), server.close()));
  const reqs = () => sent.filter((f) => f.t === "req") as Array<Extract<LinkFrame, { t: "req" }>>;
  const client = async (method: string, path: string, opts: { read?: boolean; body?: Buffer; keepOpen?: boolean } = {}) => {
    const port = await listening;
    const out: { status?: number; res?: IncomingMessage } = {};
    const q = request({ hostname: "127.0.0.1", port, path, method }, (x) => {
      out.status = x.statusCode;
      out.res = x;
      if (opts.read === false) x.pause();
      else x.resume();
    });
    q.on("error", () => {});
    closers.push(() => q.destroy());
    if (opts.body) q.write(opts.body);
    if (!opts.keepOpen) q.end();
    return { out, q };
  };
  return { relay, sent, state, reqs, client };
}
const frame = (n: number, pad: number) => `id: b:${n}\ndata: ${JSON.stringify({ type: n === 1 ? "snapshot" : "event", threadId: "t", pad: "x".repeat(pad) })}`;
const feed = (relay: ReturnType<typeof setup>["relay"], id: string, text: string) => {
  for (let i = 0; i < text.length; i += 32 * 1024) relay.onFrame("h", 1, { t: "chunk", id, seq: i, enc: "utf8", data: text.slice(i, i + 32 * 1024) });
};

describe("relay gaps", () => {
  it("a large replay to many subscribers keeps the event loop responsive", async () => {
    const t = setup();
    await t.client("GET", "/v1/threads/t/stream", { read: false });
    await vi.waitFor(() => expect(t.reqs().length).toBeGreaterThan(0), { timeout: 4000, interval: 5 });
    const id = t.reqs()[0]!.id;
    t.relay.onFrame("h", 1, { t: "res", id, status: 200, headers: { "content-type": "text/event-stream" } });
    for (let n = 1; n <= 200; n++) feed(t.relay, id, `${frame(n, 16 * 1024)}\n\n`);
    const h = monitorEventLoopDelay({ resolution: 5 });
    h.enable();
    for (let i = 0; i < 30; i++) await t.client("GET", "/v1/threads/t/stream", { read: false });
    await sleep(300);
    h.disable();
    const maxMs = h.max / 1e6;
    console.log(`relay replay: 30 subscribers x 200 frames, max event-loop delay ${maxMs.toFixed(1)} ms`);
    expect(maxMs).toBeLessThan(1500);
  });

  it("readWolves near the collect cap answers and the JSON.parse stall stays bounded", async () => {
    const t = setup();
    const read = t.relay.readWolves(() => ["/big"], { deadlineMs: 20_000 });
    await sleep(20);
    const id = t.reqs()[0]!.id;
    const text = JSON.stringify({ pad: "y".repeat(3.9 * 1024 * 1024) });
    t.relay.onFrame("h", 1, { t: "res", id, status: 200, headers: {} });
    for (let i = 0; i < text.length; i += 64 * 1024) t.relay.onFrame("h", 1, { t: "chunk", id, seq: i, enc: "utf8", data: text.slice(i, i + 64 * 1024) });
    const t0 = performance.now();
    t.relay.onFrame("h", 1, { t: "end", id });
    const out = await read;
    const ms = performance.now() - t0;
    console.log(`relay readWolves 3.9 MB answer: end frame to result (incl. sync JSON.parse) ${ms.toFixed(1)} ms`);
    expect(out.unavailable).toEqual([]);
    expect(ms).toBeLessThan(2000);
  });

  it("a held upload waits on the socket backlog, then continues and ends once it flushes", async () => {
    const t = setup();
    t.state.buffered = 4 * 1024 * 1024;
    await t.client("POST", "/v1/threads/t/attachments", { body: Buffer.alloc(1024 * 1024, 1) });
    await sleep(150);
    expect(t.sent.some((f) => f.t === "end")).toBe(false);
    t.state.buffered = 0;
    await sleep(600);
    expect(t.sent.some((f) => f.t === "end")).toBe(true);
  });

  it("onDown fails every in-flight kind and leaves no relay timer armed", async () => {
    const created = new Set<ReturnType<typeof setTimeout>>();
    const realSet = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => {
      const h = realSet(fn, ms, ...a);
      if ((ms ?? 0) >= 1000) created.add(h);
      return h;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((h: ReturnType<typeof setTimeout>) => (created.delete(h), realClear(h))) as typeof clearTimeout;
    try {
      const t = setup();
      const plain = await t.client("GET", "/v1/other");
      const stream = await t.client("GET", "/v1/threads/t/stream");
      const upload = await t.client("POST", "/v1/threads/t/attachments", { body: Buffer.alloc(1000, 1), keepOpen: true });
      const read = t.relay.readWolves(() => ["/c"], { deadlineMs: 20_000 });
      await sleep(100);
      expect(t.relay.inflight()).toBe(4);
      created.clear();
      const before = created.size;
      t.relay.onDown("h", 1);
      const out = await read;
      await sleep(100);
      expect(out.unavailable).toEqual(["w"]);
      expect([plain.out.status, stream.out.status, upload.out.status]).toEqual([503, 503, 503]);
      expect(t.relay.inflight()).toBe(0);
      expect(created.size).toBe(before);
    } finally {
      globalThis.setTimeout = realSet;
      globalThis.clearTimeout = realClear;
    }
  });
});
