/** Hub relay unit tests with a stub link: exact control over the frames the "worker" sends. */
import { createServer, request, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { LinkFrame } from "@wolfpack/protocol";
import type { Link } from "../../link.js";
import { createRelay } from "./index.js";

const closers: Array<() => void> = [];
afterEach(() => closers.splice(0).forEach((c) => c()));

function setup(hostBuffered?: number) {
  const sent: LinkFrame[] = [];
  const link = { presence: () => "online", epoch: () => 1, relayHeadTimeoutMs: 60_000, sendToHost: (_h: string, f: LinkFrame) => (sent.push(f), true) } as unknown as Link;
  const registry = { get: () => ({ host: "h" }) } as any;
  const relay = createRelay({ link, registry, hostBuffered, log: () => {} });
  const responses = new Map<string, ServerResponse>();
  const server: Server = createServer((req, res) => {
    relay.handle(req, res, "w", req.url!).catch(() => res.destroy());
    setImmediate(() => {
      const f = sent.find((x) => x.t === "req" && x.path === req.url) as any;
      if (f) responses.set(req.url!, res);
    });
  });
  closers.push(() => (server.closeAllConnections(), server.close()));
  const listening = new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as AddressInfo).port)));
  const idOf = async (path: string) => {
    for (let i = 0; i < 200; i++) {
      const f = sent.find((x) => x.t === "req" && x.path === path) as any;
      if (f) return f.id as string;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("no req frame");
  };
  const chunk = (id: string, seq: number, kb = 128) => relay.onFrame("h", 1, { t: "chunk", id, seq, enc: "b64", data: Buffer.alloc(kb * 1024, 97).toString("base64") });
  const head = (id: string) => relay.onFrame("h", 1, { t: "res", id, status: 200, headers: {} });
  const get = async (path: string, paused: boolean) => {
    const port = await listening;
    let bytes = 0;
    let body = "";
    let state: "open" | "end" | "error" = "open";
    let resp: import("node:http").IncomingMessage | undefined;
    const q = request({ hostname: "127.0.0.1", port, path }, (x) => {
      resp = x;
      if (paused) x.pause();
      x.on("data", (b) => { bytes += b.length; body += b; });
      x.on("end", () => (state = "end"));
      x.on("error", () => (state = "error"));
      x.on("aborted", () => (state = "error"));
      x.on("close", () => state === "open" && (state = x.complete ? "end" : "error"));
    });
    q.on("error", () => (state = "error"));
    q.end();
    return { answer: () => new Promise<{ status: number; json: any }>((r) => { const w = setInterval(() => { if (state === "end" && resp) { clearInterval(w); r({ status: resp.statusCode ?? 0, json: JSON.parse(body) }); } }, 5); }), read: () => resp?.resume(), pause: () => resp?.pause(), state: () => state, bytes: () => bytes };
  };
  return { relay, sent, responses, idOf, chunk, head, get };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("hub relay flow control", () => {
  it("pause and resume strictly alternate (one per paused state) and the last state is resumed once the client drains", async () => {
    const t = setup();
    const c = await t.get("/a", true);
    const id = await t.idOf("/a");
    t.head(id);
    await sleep(20);
    let seq = 0;
    while (!t.sent.some((f) => f.t === "pause") && seq < 400) {
      t.chunk(id, seq++);
      if (seq % 8 === 0) await sleep(1);
    }
    expect(t.sent.some((f) => f.t === "pause")).toBe(true);
    for (let i = 0; i < 20; i++) {
      t.chunk(id, seq++); // lots more data while (possibly) paused
      if (i % 5 === 0) await sleep(2);
    }
    c.read();
    await sleep(300);
    const flow = t.sent.filter((f) => f.t === "pause" || f.t === "resume").map((f) => f.t);
    expect(flow.length).toBeGreaterThanOrEqual(2);
    flow.forEach((x, i) => expect(x).toBe(i % 2 === 0 ? "pause" : "resume")); // never two pauses or two resumes in a row
    expect(flow.at(-1)).toBe("resume");
  });

  it("host cap: the slow hog is cut, not the fast innocent stream whose chunk crossed the cap", async () => {
    const t = setup(4 * 1024 * 1024);
    const hog = await t.get("/hog", true);
    const fast = await t.get("/fast", false);
    const hogId = await t.idOf("/hog");
    const fastId = await t.idOf("/fast");
    t.head(hogId);
    t.head(fastId);
    await sleep(20);
    const hogRes = t.responses.get("/hog")!;
    let seq = 0;
    // Fill the hog's queue to ~3.9 MB, just under the 4 MB test cap (socket buffers absorb the first part).
    while (hogRes.writableLength < 3.9 * 1024 * 1024 && seq < 20000) {
      t.chunk(hogId, seq++, 16);
      if (seq % 64 === 0) await sleep(1);
    }
    expect(hogRes.writableLength).toBeGreaterThanOrEqual(3.9 * 1024 * 1024);
    expect(hog.state()).toBe("open");
    // The innocent keeps streaming; its own queue stays small, but the host total crosses 4 MB.
    for (let i = 0; i < 40; i++) {
      t.chunk(fastId, i);
      await sleep(5);
    }
    await sleep(100);
    expect(t.sent.filter((f) => f.t === "cancel").map((f: any) => f.id)).toEqual([hogId]);
    expect(hogRes.destroyed).toBe(true);
    expect(t.responses.get("/fast")!.destroyed).toBe(false);
    t.relay.onFrame("h", 1, { t: "end", id: fastId });
    await sleep(100);
    expect(fast.state()).toBe("end");
    expect(fast.bytes()).toBe(40 * 128 * 1024);
  });
});

describe("hub relay of a worker's error answer", () => {
  /** The answer the client gets when the worker replies `body` with `status`. */
  async function answer(status: number, body: unknown): Promise<{ status: number; json: any }> {
    const t = setup();
    const c = await t.get("/e", false);
    const id = await t.idOf("/e");
    t.relay.onFrame("h", 1, { t: "res", id, status, headers: { "content-type": "application/json" } });
    t.relay.onFrame("h", 1, { t: "chunk", id, seq: 0, enc: "b64", data: Buffer.from(JSON.stringify(body)).toString("base64") });
    t.relay.onFrame("h", 1, { t: "end", id });
    return await c.answer();
  }

  // Expected values are what the old toV1ErrorBody gave for the same flat body: the v1 code's own status, not the status the worker sent.
  it("keeps the code, message, details and v1 status of a flat wolfd-style body (older workers still send it)", async () => {
    const r = await answer(409, { code: "thread_closed", message: "closed", retryable: false, details: { thread: "t1" } });
    expect(r.status).toBe(409);
    expect(r.json.error).toMatchObject({ code: "thread_closed", message: "closed", details: { thread: "t1" } });
    const expected: Array<[string, number]> = [["not_ready", 422], ["preview_stale", 409], ["kb_unavailable", 409], ["knowledge_disabled", 409], ["busy", 409]];
    for (const [code, status] of expected) {
      const x = await answer(409, { code, message: "m", retryable: false });
      expect([code, x.status, x.json.error.code, x.json.error.message]).toEqual([code, status, code, "m"]);
    }
  });

  it("maps the flat legacy codes to their v1 code, status and reason", async () => {
    const cases: Array<[number, string, number, string, Record<string, string>]> = [
      [409, "memory_busy", 409, "busy", { a: "1", reason: "memory_busy" }],
      [409, "thread_running", 409, "busy", { reason: "thread_running" }],
      [403, "request_forbidden", 403, "forbidden", { reason: "request_forbidden" }],
      [409, "request_pending", 409, "conflict", { reason: "request_pending" }],
    ];
    for (const [sent, code, status, v1, details] of cases) {
      const x = await answer(sent, { code, message: "m", ...(code === "memory_busy" ? { details: { a: "1" } } : {}) });
      expect([code, x.status, x.json.error.code, x.json.error.message, x.json.error.details]).toEqual([code, status, v1, "m", details]);
    }
    const u = await answer(401, { code: "unauthorized", message: "m" });
    expect([u.status, u.json.error.code]).toEqual([401, "unauthenticated"]);
  });

  it("keeps the incoming status for an unknown flat code, with the generic code for it", async () => {
    const x = await answer(418, { code: "weird", message: "teapot" });
    expect([x.status, x.json.error.code, x.json.error.message]).toEqual([418, "invalid_request", "teapot"]);
  });

  it("still takes the envelope, and a 503 engine_error is machine_offline", async () => {
    const e = await answer(409, { error: { code: "busy", message: "m", details: { x: "1" } } });
    expect(e.status).toBe(409);
    expect(e.json.error).toMatchObject({ code: "busy", message: "m", details: { x: "1" } });
    const o = await answer(503, { code: "engine_error", message: "down" });
    expect([o.status, o.json.error.code]).toEqual([503, "machine_offline"]);
  });
});
