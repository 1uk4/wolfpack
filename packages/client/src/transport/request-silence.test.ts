import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createV1Client } from "../index.js";

let server: Server | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  server?.closeAllConnections();
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  server = undefined;
});

async function serve(handle: (n: number, res: ServerResponse, req: IncomingMessage) => void): Promise<string> {
  let n = 0;
  server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.flushHeaders();
    handle(++n, res, req);
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const word = (id: number, w: string) => `id: a:${id}\ndata: ${JSON.stringify({ w })}\n\n`;
const client = (baseUrl: string, streamSilenceMs: number, streamRetryBaseMs = 1) => createV1Client({ baseUrl, token: "t", streamSilenceMs, streamRetryBaseMs });
const fake = (fetch: typeof globalThis.fetch, streamSilenceMs: number) =>
  createV1Client({ baseUrl: "http://hub.invalid", token: "t", fetch, streamSilenceMs, streamRetryBaseMs: 1 });
const unanswered = (init: RequestInit | undefined) =>
  new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
const words = async (stream: AsyncIterable<unknown>) => {
  const out: string[] = [];
  for await (const e of stream) out.push((e as { w: string }).w);
  return out;
};

describe("a silent stream", () => {
  it("is dropped and resumed from the last id, with every word once", async () => {
    const resumedFrom: unknown[] = [];
    const url = await serve((n, res, req) => {
      resumedFrom.push(req.headers["last-event-id"]);
      if (n === 1) res.write(word(1, "one") + word(2, "two"));
      else res.end(word(3, "three") + "data: [DONE]\n\n");
    });
    expect(await words(client(url, 100).events.stream())).toEqual(["one", "two", "three"]);
    expect(resumedFrom).toEqual([undefined, "a:2"]);
  });

  it("is kept while pings arrive, however long it has no text", async () => {
    let connections = 0;
    const url = await serve((n, res) => {
      connections = n;
      let pings = 0;
      const t = setInterval(() => {
        if (++pings < 12) return void res.write(": ka\n\n");
        clearInterval(t);
        res.end(word(1, "late") + "data: [DONE]\n\n");
      }, 50);
    });
    expect(await words(client(url, 300).events.stream())).toEqual(["late"]);
    expect(connections).toBe(1);
  });

  it("waits longer before each further reconnect", async () => {
    const at: number[] = [];
    const url = await serve((n, res) => {
      at.push(Date.now());
      if (n === 4) res.end(word(1, "back") + "data: [DONE]\n\n");
    });
    await words(client(url, 50, 100).events.stream());
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    expect(gaps[1]! - gaps[0]!).toBeGreaterThan(50);
    expect(gaps[2]! - gaps[1]!).toBeGreaterThan(100);
  });

  it("does not end the stream for good after many silent connections", async () => {
    const url = await serve((n, res) => {
      if (n === 11) res.end(word(1, "back") + "data: [DONE]\n\n");
    });
    expect(await words(client(url, 30, 0).events.stream())).toEqual(["back"]);
  });

  it("leaves no silence timer behind when the caller aborts", async () => {
    const url = await serve((_, res) => void res.write(word(1, "one")));
    const set = vi.spyOn(globalThis, "setTimeout");
    const clear = vi.spyOn(globalThis, "clearTimeout");
    const ctl = new AbortController();
    for await (const _ of client(url, 60_000).events.stream(undefined, { signal: ctl.signal })) setImmediate(() => ctl.abort());
    const armed = set.mock.calls.flatMap((c, i) => (c[1] === 60_000 ? [set.mock.results[i]!.value] : []));
    expect(armed.length).toBeGreaterThan(0);
    for (const t of armed) expect(clear).toHaveBeenCalledWith(t);
  });

  it("is reconnected when the response headers never arrive", async () => {
    let calls = 0;
    const fetch: typeof globalThis.fetch = (_, init) =>
      ++calls === 1 ? unanswered(init) : Promise.resolve(new Response(word(1, "back") + "data: [DONE]\n\n"));
    expect(await words(fake(fetch, 50).events.stream())).toEqual(["back"]);
  });

  it("gives up with a timeout error when the server never answers", async () => {
    await expect(words(fake((_, init) => unanswered(init), 5).events.stream())).rejects.toMatchObject({ code: "timeout" });
  });

  it("starts the delay over after a connection that sent only pings", async () => {
    const at: number[] = [];
    const url = await serve((n, res) => {
      at.push(Date.now());
      if (n === 3) res.write(": ka\n\n");
      if (n === 4) res.end(word(1, "back") + "data: [DONE]\n\n");
    });
    await words(client(url, 60, 200).events.stream());
    expect(at[3]! - at[2]!).toBeLessThan(at[2]! - at[1]!);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("is never dropped when the limit is %s", async (limit) => {
    let connections = 0;
    const url = await serve((n, res) => {
      connections = n;
      setTimeout(() => res.end(word(1, "slow") + "data: [DONE]\n\n"), n > 2 ? 0 : 50);
    });
    expect(await words(client(url, limit).events.stream())).toEqual(["slow"]);
    expect(connections).toBe(1);
  });

  it("is reconnected although cancelling the dead body never finishes", async () => {
    let calls = 0;
    const dead = () => new ReadableStream({ cancel: () => new Promise<void>(() => {}) });
    const fetch: typeof globalThis.fetch = () => Promise.resolve(new Response(++calls === 1 ? dead() : word(1, "back") + "data: [DONE]\n\n"));
    expect(await words(fake(fetch, 50).events.stream())).toEqual(["back"]);
  });
});
