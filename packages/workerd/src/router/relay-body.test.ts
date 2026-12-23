/** Worker side of a streamed request body (hub -> worker chunk frames), tested at WorkerRelay with a local server standing in for wolfd. */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { LinkFrame } from "@wolfpack/protocol";
import { WorkerRelay } from "./relay.js";

const closers: Array<() => void> = [];
afterEach(() => closers.splice(0).forEach((c) => c()));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => unknown, what: string) => {
  for (let i = 0; i < 300 && !cond(); i++) await sleep(10);
  if (!cond()) throw new Error(`timed out: ${what}`);
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

async function local(onReq: (req: IncomingMessage, res: ServerResponse) => void) {
  const s = createServer(onReq);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  closers.push(() => (s.closeAllConnections(), s.close()));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const chunk = (id: string, seq: number, b: Buffer): LinkFrame => ({ t: "chunk", id, seq, enc: "b64", data: b.toString("base64") });
const req = (id: string, contentLength?: number): Extract<LinkFrame, { t: "req" }> => ({
  t: "req",
  id,
  method: "POST",
  path: "/v1/threads/a%2Fhome/attachments",
  headers: { "x-attachment-name": "a.png", "content-type": "image/png" },
  streamBody: true,
  ...(contentLength !== undefined ? { contentLength } : {}),
});

describe("WorkerRelay streamed request body", () => {
  it("pipes hub chunk frames to the local request in order and answers when the body ends", async () => {
    const got: { len?: string; name?: string; hash?: string } = {};
    const base = await local((rq, rs) => {
      const parts: Buffer[] = [];
      rq.on("data", (c: Buffer) => parts.push(c));
      rq.on("end", () => {
        const all = Buffer.concat(parts);
        Object.assign(got, { len: rq.headers["content-length"], name: rq.headers["x-attachment-name"], hash: sha(all) });
        rs.writeHead(201, { "content-type": "application/json" });
        rs.end(JSON.stringify({ bytes: all.length }));
      });
    });
    const sent: LinkFrame[] = [];
    const relay = new WorkerRelay({ baseUrl: () => base, send: (f) => (sent.push(f), true) });
    const body = Buffer.alloc(600_000);
    for (let i = 0; i < body.length; i++) body[i] = (i * 13 + 5) & 255;
    relay.handle(req("u1", body.length));
    for (let i = 0, s = 0; i < body.length; i += 200_000) relay.body(chunk("u1", s++, body.subarray(i, i + 200_000)));
    relay.body({ t: "end", id: "u1" });
    await until(() => sent.some((f) => f.t === "end"), "end");
    expect(got).toEqual({ len: "600000", name: "a.png", hash: sha(body) });
    expect(sent.find((f) => f.t === "res")).toMatchObject({ status: 201 });
    expect(relay.inflight()).toBe(0);
  });

  it("cancel mid-body aborts the local request and later chunks are ignored", async () => {
    let aborted = false;
    const base = await local((rq) => {
      rq.on("data", () => {});
      rq.on("close", () => {
        if (!rq.complete) aborted = true;
      });
    });
    const sent: LinkFrame[] = [];
    const relay = new WorkerRelay({ baseUrl: () => base, send: (f) => (sent.push(f), true) });
    relay.handle(req("u2"));
    relay.body(chunk("u2", 0, Buffer.alloc(1000, 1)));
    await sleep(50);
    relay.cancel("u2");
    relay.body(chunk("u2", 1, Buffer.alloc(1000, 1)));
    await until(() => aborted, "local request aborted");
    expect(relay.inflight()).toBe(0);
    expect(sent.filter((f) => f.t === "rerr")).toEqual([]);
  });

  it("tells the hub to pause when a write to the local request backs up and to resume once it drains", async () => {
    let release: (() => void) | undefined;
    const base = await local((rq, rs) => {
      rq.pause();
      release = () => {
        rq.on("data", () => {});
        rq.on("end", () => rs.end("ok"));
        rq.resume();
      };
    });
    const sent: LinkFrame[] = [];
    const relay = new WorkerRelay({ baseUrl: () => base, send: (f) => (sent.push(f), true) });
    relay.handle(req("u3"));
    for (let s = 0; s < 80 && !sent.some((f) => f.t === "pause"); s++) {
      relay.body(chunk("u3", s, Buffer.alloc(200_000, 7)));
      await sleep(10);
    }
    expect(sent.filter((f) => f.t === "pause")).toHaveLength(1);
    // the pause can fire before the local server has even seen the request
    await until(() => release, "local server received the request");
    release!();
    await until(() => sent.some((f) => f.t === "resume"), "resume");
    relay.body({ t: "end", id: "u3" });
    await until(() => sent.some((f) => f.t === "end"), "end");
  });

  it("fails the request when chunk frames arrive out of order", async () => {
    const base = await local((rq) => rq.on("data", () => {}));
    const sent: LinkFrame[] = [];
    const relay = new WorkerRelay({ baseUrl: () => base, send: (f) => (sent.push(f), true) });
    relay.handle(req("u5"));
    relay.body(chunk("u5", 0, Buffer.alloc(10, 1)));
    relay.body(chunk("u5", 2, Buffer.alloc(10, 1))); // seq 1 is missing
    expect(sent.find((f) => f.t === "rerr")).toMatchObject({ id: "u5", code: "bad_request" });
    expect(relay.inflight()).toBe(0);
  });

  it("fails the request when the body runs past its declared Content-Length", async () => {
    const base = await local((rq) => rq.on("data", () => {}));
    const sent: LinkFrame[] = [];
    const relay = new WorkerRelay({ baseUrl: () => base, send: (f) => (sent.push(f), true) });
    relay.handle(req("u6", 15));
    relay.body(chunk("u6", 0, Buffer.alloc(10, 1)));
    relay.body(chunk("u6", 1, Buffer.alloc(10, 1))); // 20 > 15
    expect(sent.find((f) => f.t === "rerr")).toMatchObject({ id: "u6", code: "bad_request" });
    expect(relay.inflight()).toBe(0);
  });

  it("relays wolfd's answer when it replies before the body ends, and ignores the body frames that follow", async () => {
    const base = await local((rq, rs) => {
      rs.writeHead(413, { "content-type": "application/json" });
      rs.end('{"code":"too_large"}');
      rq.resume();
    });
    const sent: LinkFrame[] = [];
    const relay = new WorkerRelay({ baseUrl: () => base, send: (f) => (sent.push(f), true) });
    relay.handle(req("u7"));
    relay.body(chunk("u7", 0, Buffer.alloc(10, 1))); // the local request line goes out with the first bytes
    await until(() => sent.some((f) => f.t === "end"), "answer end");
    expect(sent.find((f) => f.t === "res")).toMatchObject({ status: 413 });
    relay.body(chunk("u7", 1, Buffer.alloc(10, 1)));
    relay.body({ t: "end", id: "u7" });
    expect(sent.filter((f) => f.t === "rerr")).toEqual([]);
    expect(relay.inflight()).toBe(0);
  });

  it("ignores a body frame for an id it does not know", () => {
    const sent: LinkFrame[] = [];
    const relay = new WorkerRelay({ baseUrl: () => "http://127.0.0.1:1", send: (f) => (sent.push(f), true) });
    relay.body(chunk("nope", 0, Buffer.alloc(10, 1)));
    relay.body({ t: "end", id: "nope" });
    expect(sent).toEqual([]);
  });

  it("refuses a chunk over the frame bound by failing the request", async () => {
    const base = await local((rq) => rq.on("data", () => {}));
    const sent: LinkFrame[] = [];
    const relay = new WorkerRelay({ baseUrl: () => base, send: (f) => (sent.push(f), true) });
    relay.handle(req("u4"));
    relay.body(chunk("u4", 0, Buffer.alloc(300 * 1024, 1)));
    expect(sent.find((f) => f.t === "rerr")).toMatchObject({ id: "u4", code: "bad_request" });
    expect(relay.inflight()).toBe(0);
  });
});
