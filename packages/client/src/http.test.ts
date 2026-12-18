import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StubServer } from "@wolfpack/protocol/testing";
import { PROTOCOL_VERSION_HEADER } from "@wolfpack/protocol";
import {
  BusyError,
  HttpConsoleClient,
  NotFoundError,
  ProtocolError,
  type SnapshotEvent,
} from "./index.js";
import { collect, homeThread, runBehaviours } from "./behaviours.js";

// Fresh stub per test: threads (and running turns) are stateful.
let stub: StubServer;
let url = "";
beforeEach(async () => {
  stub = new StubServer({ delayMs: 5 });
  url = await stub.listen();
});
afterEach(() => stub.close());

const make = (opts: Partial<ConstructorParameters<typeof HttpConsoleClient>[0]> = {}) =>
  new HttpConsoleClient({ baseUrl: url, retryDelayMs: 5, ...opts });

runBehaviours("http ↔ stub", () => make());

describe("request timeout (work-wolfpack-FpEanzS)", () => {
  /** A fetch that never answers until its signal aborts, then rejects with the signal's reason like real fetch. */
  const hang: typeof fetch = (_i, init) =>
    new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(init.signal!.reason)));

  it("a request nobody answers fails with a retryable engine_error flagged timedOut after requestTimeoutMs", async () => {
    const c = make({ fetch: hang, requestTimeoutMs: 40 });
    const err = await c.listWolves().then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ProtocolError);
    expect(err).toMatchObject({ code: "engine_error", retryable: true, timedOut: true, message: "wolf did not answer in time (40 ms)" });
  });

  it("a stream request is not timed out", async () => {
    const seen: AbortSignal[] = [];
    const slow: typeof fetch = async (_i, init) => {
      await new Promise((r) => setTimeout(r, 120));
      seen.push(init!.signal!);
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          init!.signal!.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
        },
      });
      return new Response(body, { status: 200 });
    };
    const ctl = new AbortController();
    const c = make({ fetch: slow, requestTimeoutMs: 30 });
    const next = c.watchMemory("alpha", { signal: ctl.signal })[Symbol.asyncIterator]().next();
    await new Promise((r) => setTimeout(r, 200));
    expect(seen[0]!.aborted).toBe(false);
    ctl.abort();
    await next;
  });
});

/** Wraps fetch so the first stream response dies (network error) after `frames` SSE frames. */
function dropFirstStream(frames: number, calls: Request[] = []): typeof fetch {
  let dropped = false;
  return async (input, init) => {
    const res = await fetch(input, init);
    calls.push(new Request(input as string, init));
    if (dropped || !String(input).endsWith("/stream") || !res.body) return res;
    dropped = true;
    const reader = res.body.getReader();
    let seen = 0;
    const dec = new TextDecoder();
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (seen >= frames) {
          await reader.cancel();
          return c.error(new TypeError("terminated"));
        }
        const { done, value } = await reader.read();
        if (done) return c.close();
        seen += (dec.decode(value, { stream: true }).match(/\n\n/g) ?? []).length;
        c.enqueue(value);
      },
    });
    return new Response(body, { status: res.status, headers: res.headers });
  };
}

function sseResponse(frames: string[]): Response {
  return new Response(frames.map((f) => `${f}\n\n`).join(""), { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

describe("HttpConsoleClient", () => {
  it("sends the protocol version header on every request", async () => {
    const seen: (string | null)[] = [];
    const c = make({
      fetch: async (input, init) => {
        seen.push(new Headers(init?.headers).get(PROTOCOL_VERSION_HEADER));
        return fetch(input, init);
      },
    });
    const id = await homeThread(c);
    await c.getThread(id);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen.every((v) => v === "1")).toBe(true);
  });

  it("getThread pages through the limit/before query", async () => {
    const urls: string[] = [];
    const c = make({ fetch: async (input, init) => (urls.push(String(input)), fetch(input, init)) });
    const id = await homeThread(c);
    const page = await c.getThread(id, { limit: 5 });
    expect(page.hasMore).toBe(false);
    await c.getThread(id, { limit: 5, before: "x" });
    expect(urls.some((u) => u.endsWith("?limit=5"))).toBe(true);
    expect(urls.some((u) => u.endsWith("?limit=5&before=x"))).toBe(true);
  });

  it("auto-resumes across a dropped connection without gaps or duplicates", async () => {
    const plain = make();
    const id = await homeThread(plain);
    await plain.submit(id, "go");
    const reference = await collect(plain.watch(id));

    await plain.submit(id, "again");
    const calls: Request[] = [];
    const c = make({ fetch: dropFirstStream(4, calls) });
    const events = await collect(c.watch(id));
    const streams = calls.filter((r) => r.url.endsWith("/stream"));
    expect(streams.length).toBeGreaterThanOrEqual(2);
    expect(streams[1].headers.get("Last-Event-ID")).not.toBeNull();
    const ids = events.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (let i = 1; i < ids.length; i++) expect(ids[i]).toBe(ids[i - 1] + 1);
    expect(events[0].type).toBe("turn-start");
    expect(events.at(-1)?.type).toBe("turn-end");
    expect(events.length).toBe(reference.length);
  });

  it("gives up with a retryable ProtocolError after bounded retries", async () => {
    const c = make({
      maxStreamRetries: 2,
      fetch: async (input) => {
        if (String(input).endsWith("/stream")) throw new TypeError("fetch failed");
        return fetch(input);
      },
    });
    const id = await homeThread(c);
    await expect(collect(c.watch(id))).rejects.toMatchObject({ name: "ProtocolError", code: "engine_error", retryable: true });
  });

  it("folds a snapshot on a stale cursor: onSnapshot fires, events continue", async () => {
    const c = make();
    const id = await homeThread(c);
    await c.submit(id, "first");
    await collect(c.watch(id));
    await c.submit(id, "second"); // new turn clears the replay buffer
    const seq = (await c.getThread(id)).lastEventId;
    const snaps: SnapshotEvent[] = [];
    const events = await collect(c.watch(id, { from: 0, onSnapshot: (s) => snaps.push(s) }));
    expect(snaps).toHaveLength(1);
    expect(snaps[0].upToId).toBeGreaterThanOrEqual(1);
    expect(snaps[0].thread.id).toBe(id);
    expect(events.every((e) => (e.type as string) !== "snapshot")).toBe(true);
    expect(events.every((e) => e.id > snaps[0].upToId)).toBe(true);
    expect(events.at(-1)?.type).toBe("turn-end");
    expect(seq).toBeGreaterThan(0);
  });

  it("a mid-stream snapshot reaches onSnapshot in order and the stream continues after it", async () => {
    const env = { threadId: "t", at: "2026-01-01T00:00:00Z", actor: { id: "w", kind: "wolf" } };
    const frames = [
      { id: 1, type: "turn-start", turnId: "a" },
      { id: 2, type: "text-delta", turnId: "a", text: "stale" },
      {
        id: 2, type: "snapshot", upToId: 2, inFlight: { turnId: "a", text: "the full text" },
        thread: { id: "t", wolf: "w", title: "t", kind: "home", busy: true, lastEventId: 2, updatedAt: env.at, messages: [{ id: "m", role: "assistant", text: "the full text", at: env.at }] },
      },
      { id: 3, type: "turn-end", turnId: "a", reason: "complete" },
    ];
    const body = frames.map((f) => `id: ${f.id}\ndata: ${JSON.stringify({ ...env, ...f })}\n\n`).join("") + "data: [DONE]\n\n";
    const c = make({
      fetch: async (input) =>
        String(input).endsWith("/stream") ? new Response(body, { headers: { "Content-Type": "text/event-stream" } }) : fetch(input),
    });
    const order: string[] = [];
    const snaps: SnapshotEvent[] = [];
    for await (const e of c.watch("t", { onSnapshot: (s) => (order.push("snapshot"), snaps.push(s)) })) order.push(e.type);
    expect(order).toEqual(["turn-start", "text-delta", "snapshot", "turn-end"]);
    expect(snaps[0].inFlight?.text).toBe("the full text");
    expect(snaps[0].thread.messages.at(-1)?.text).toBe("the full text");
  });

  it("a dropped watch resumes with the last <boot>:<seq> cursor, ping included, and a new boot's lower ids are not dropped", async () => {
    const env = { threadId: "t", at: "2026-01-01T00:00:00Z", actor: { id: "w", kind: "wolf" } };
    const frame = (cursor: string, o: object) => `id: ${cursor}\ndata: ${JSON.stringify({ ...env, ...o })}\n\n`;
    const sent: Array<string | null> = [];
    const c = new HttpConsoleClient({
      baseUrl: "http://x",
      retryDelayMs: 1,
      fetch: async (input, init) => {
        sent.push(new Request(input as string, init).headers.get("last-event-id"));
        const body =
          sent.length === 1
            ? frame("b1:8", { id: 8, type: "turn-start", turnId: "a" }) + frame("b1:9", { id: 9, type: "text-delta", turnId: "a", text: "x" }) + "id: b1:12\n\n" // then the connection drops
            : // wolfd restarted: the hub resyncs with a snapshot whose ids restart below the old ones
              frame("b2:2", { id: 2, type: "snapshot", upToId: 2, thread: { id: "t", wolf: "w", title: "t", kind: "home", busy: true, lastEventId: 2, updatedAt: env.at, messages: [] } }) +
              frame("b2:3", { id: 3, type: "turn-end", turnId: "a", reason: "complete" });
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      },
    });
    const snaps: SnapshotEvent[] = [];
    const got = await collect(c.watch("t", { onSnapshot: (s) => snaps.push(s) }));
    expect(got.map((e) => [e.type, e.id])).toEqual([["turn-start", 8], ["text-delta", 9], ["turn-end", 3]]);
    expect(snaps.map((s) => s.upToId)).toEqual([2]);
    expect(sent).toEqual([null, "b1:12"]);
  });

  it("watch reconnects from the last frame cursor when the stream goes silent past idleMs, and a keepalive keeps it open", async () => {
    const ev = (o: object) => JSON.stringify({ threadId: "t", at: "2026-01-01T00:00:00Z", actor: { id: "w", kind: "wolf" }, ...o });
    const enc = new TextEncoder();
    const requests: Array<string | null> = [];
    const c = new HttpConsoleClient({
      baseUrl: "http://x",
      retryDelayMs: 1,
      fetch: async (_i, init) => {
        requests.push(new Headers(init?.headers).get("Last-Event-ID"));
        if (requests.length === 1) {
          // One frame, then silence until the client aborts (a half-open connection).
          return new Response(
            new ReadableStream<Uint8Array>({
              start(ctl) {
                ctl.enqueue(enc.encode(`id: ab12:1\ndata: ${ev({ id: 1, type: "turn-start", turnId: "a" })}\n\n`));
                init?.signal?.addEventListener("abort", () => ctl.error(new TypeError("aborted")));
              },
            }),
          );
        }
        return sseResponse([`id: ab12:2\ndata: ${ev({ id: 2, type: "turn-end", turnId: "a", reason: "complete" })}`, "data: [DONE]"]);
      },
    });
    const events = await collect(c.watch("t", { idleMs: 40 }));
    expect(events.map((e) => e.type)).toEqual(["turn-start", "turn-end"]);
    expect(requests).toEqual([null, "ab12:1"]); // the opaque <boot>:<seq> of the last frame
  });

  it("skips unknown event types and throws on invalid known events", async () => {
    const ev = (o: object) => JSON.stringify({ id: 1, threadId: "t", at: "2026-01-01T00:00:00Z", actor: { id: "w", kind: "wolf" }, ...o });
    const good = ev({ type: "turn-start", turnId: "a" });
    const unknown = JSON.stringify({ ...JSON.parse(ev({ type: "from-the-future", x: 1 })), id: 2 });
    const end = JSON.stringify({ ...JSON.parse(ev({ type: "turn-end", turnId: "a", reason: "complete" })), id: 3 });
    const c = new HttpConsoleClient({
      baseUrl: "http://x",
      fetch: async () => sseResponse([`id: 1\ndata: ${good}`, `id: 2\ndata: ${unknown}`, `id: 3\ndata: ${end}`, "data: [DONE]"]),
    });
    expect((await collect(c.watch("t"))).map((e) => e.type)).toEqual(["turn-start", "turn-end"]);

    const bad = JSON.stringify({ ...JSON.parse(ev({ type: "text-delta", turnId: "a" })), id: 2 }); // missing text
    const c2 = new HttpConsoleClient({
      baseUrl: "http://x",
      fetch: async () => sseResponse([`id: 1\ndata: ${good}`, `id: 2\ndata: ${bad}`]),
    });
    await expect(collect(c2.watch("t"))).rejects.toMatchObject({ name: "ProtocolError", code: "invalid_request" });
  });

  it("maps error envelopes by code", async () => {
    const c = make();
    const id = await homeThread(c);
    await c.submit(id, "one");
    await expect(c.submit(id, "two")).rejects.toBeInstanceOf(BusyError);
    await collect(c.watch(id));
    await expect(c.getThread("nope/missing")).rejects.toBeInstanceOf(NotFoundError);
    await expect(c.listThreads("no-such-wolf")).rejects.toBeInstanceOf(NotFoundError);

    const old = make({
      fetch: (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as object), [PROTOCOL_VERSION_HEADER]: "99" } }),
    });
    await expect(old.listWolves()).rejects.toMatchObject({ name: "ProtocolError", code: "version_mismatch" });
    await expect(old.listWolves()).rejects.toBeInstanceOf(ProtocolError);
  });

  it("maps by envelope code even when the HTTP status disagrees", async () => {
    const c = new HttpConsoleClient({
      baseUrl: "http://x",
      fetch: async () => new Response(JSON.stringify({ code: "busy", message: "m", retryable: true }), { status: 500 }),
    });
    await expect(c.submit("t", "x")).rejects.toBeInstanceOf(BusyError);
  });

  it("submit always sends an explicit whenBusy (default reject)", async () => {
    const bodies: unknown[] = [];
    const c = new HttpConsoleClient({
      baseUrl: "http://x",
      fetch: async (_i, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ messageId: "m", disposition: "started" }), { status: 200 });
      },
    });
    await c.submit("a/b", "hi");
    await c.submit("a/b", "hi", { whenBusy: "steer" });
    expect(bodies).toEqual([
      { input: "hi", whenBusy: "reject" },
      { input: "hi", whenBusy: "steer" },
    ]);
  });
});

describe("memory actions", () => {
  it("map the stub's inert wolf to ProtocolError memory_unavailable", async () => {
    const c = make();
    const wolf = (await c.listWolves())[0].name;
    await expect(c.consolidateMemory(wolf)).rejects.toMatchObject({ name: "ProtocolError", code: "memory_unavailable" });
    await expect(c.promoteMemory(wolf)).rejects.toMatchObject({ code: "memory_unavailable" });
    await expect(c.promoteMemory("nope")).rejects.toBeInstanceOf(NotFoundError);
  });

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  it("promote: 202 started and already_running resolve, 409 envelope rejects", async () => {
    const replies = [
      json(202, { jobId: "j1", status: "started" }),
      json(202, { jobId: "j1", status: "already_running" }),
      json(409, { code: "promote_unavailable", message: "no kb roots", retryable: false }),
    ];
    const c = make({ fetch: (async () => replies.shift()!) as typeof fetch });
    expect(await c.promoteMemory("w")).toEqual({ jobId: "j1", status: "started" });
    expect(await c.promoteMemory("w")).toEqual({ jobId: "j1", status: "already_running" });
    await expect(c.promoteMemory("w")).rejects.toMatchObject({ code: "promote_unavailable" });
  });

  it("consolidate parses the response", async () => {
    const body = { observationsProcessed: 2, topicsCreated: 1, topicsMerged: 0, topicsSkipped: 0, claimsSubmitted: 0, topicIds: ["a"] };
    const c = make({ fetch: (async () => json(200, body)) as typeof fetch });
    expect(await c.consolidateMemory("w")).toEqual(body);
  });

  it("consolidate accepts the 202 job answer of a new wolfd", async () => {
    const c = make({ fetch: (async () => json(202, { jobId: "consolidate-1" })) as typeof fetch });
    expect(await c.consolidateMemory("w")).toEqual({ jobId: "consolidate-1" });
  });
});

describe("unknown error codes", () => {
  it("keep the server's message and retryable flag as a generic engine_error", async () => {
    const reply = () => new Response(JSON.stringify({ code: "from_the_future", message: "try again soon", retryable: true }), { status: 409, headers: { "Content-Type": "application/json" } });
    const c = make({ fetch: (async () => reply()) as typeof fetch });
    await expect(c.promoteMemory("w")).rejects.toMatchObject({ name: "ProtocolError", code: "engine_error", message: "try again soon", retryable: true });
  });
});

describe("children and ledger", () => {
  it("list a thread's children and read a child's ledger; a missing thread is NotFoundError", async () => {
    const c = make();
    const home = await homeThread(c);
    expect(await c.listChildren(home)).toEqual([]);
    await expect(c.listChildren("nope/nope")).rejects.toBeInstanceOf(NotFoundError);
    await expect(c.getLedger(home)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("HttpConsoleClient watchHubEvents", () => {
  const sse = (frames: string) => new Response(new TextEncoder().encode(frames), { headers: { "Content-Type": "text/event-stream" } });
  it("yields events, sends the API key, and reconnects with the last frame id (resync included) as Last-Event-ID", async () => {
    const seen: { url: string; cursor: string | null; key: string | null }[] = [];
    const ctl = new AbortController();
    const f: typeof fetch = async (input, init) => {
      const req = new Request(input as string, init);
      seen.push({ url: req.url, cursor: req.headers.get("last-event-id"), key: req.headers.get("authorization") });
      if (seen.length === 1) return sse(`id: b:0\ndata: {"type":"resync","id":0,"at":"2026-10-29T00:00:00.000Z"}\n\nid: b:1\ndata: {"type":"kb.changed","id":1,"at":"2026-10-29T00:00:00.000Z","entryIds":["e"]}\n\n`);
      return sse(`id: b:2\ndata: {"type":"future.thing","id":2,"at":"x"}\n\nid: b:3\ndata: {"type":"work.changed","id":3,"at":"2026-10-29T00:00:00.000Z","itemId":"i","event":"work.updated"}\n\n`);
    };
    const c = new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid", token: "sekret" }, fetch: f, retryDelayMs: 1 });
    const got: string[] = [];
    for await (const ev of c.watchHubEvents({ signal: ctl.signal })) {
      got.push(ev.type);
      if (got.length === 3) ctl.abort();
    }
    expect(got).toEqual(["resync", "kb.changed", "work.changed"]); // the unknown type is skipped
    expect(seen[0]).toEqual({ url: "http://hub.invalid/v1/events", cursor: null, key: "Bearer sekret" });
    expect(seen[1].cursor).toBe("b:1");
  });
  it("advances the cursor past a frame of a type it does not know (a v1 pack event), so a reconnect does not replay it", async () => {
    const seen: (string | null)[] = [];
    const ctl = new AbortController();
    const f: typeof fetch = async (input, init) => {
      const req = new Request(input as string, init);
      seen.push(req.headers.get("last-event-id"));
      if (seen.length === 1) return sse(`id: b:7\ndata: {"type":"pack.revision","id":"b:7","at":"2026-12-01T10:00:00.000Z","actor":{"kind":"system","id":"hub"},"data":{"revision":2,"previous":1}}\n\n`);
      ctl.abort();
      return sse("");
    };
    const c = new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid", token: "sekret" }, fetch: f, retryDelayMs: 1 });
    for await (const _ of c.watchHubEvents({ signal: ctl.signal })) void _;
    expect(seen).toEqual([null, "b:7"]);
  });
  it("advances the cursor on id-only keepalive frames without yielding them, and ignores comment keepalives", async () => {
    const cursors: (string | null)[] = [];
    const ctl = new AbortController();
    const f: typeof fetch = async (input, init) => {
      const req = new Request(input as string, init);
      cursors.push(req.headers.get("last-event-id"));
      if (cursors.length === 1) return sse(`id: b:1\ndata: {"type":"kb.changed","id":1,"at":"2026-10-29T00:00:00.000Z","entryIds":["e"]}\n\n: ping\n\nid: b:7\n\n`);
      return sse(`id: b:8\ndata: {"type":"kb.changed","id":8,"at":"2026-10-29T00:00:00.000Z","entryIds":["f"]}\n\n`);
    };
    const c = new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid", token: "t" }, fetch: f, retryDelayMs: 1 });
    const got: number[] = [];
    for await (const ev of c.watchHubEvents({ signal: ctl.signal })) {
      got.push(ev.id as number);
      if (got.length === 2) ctl.abort();
    }
    expect(got).toEqual([1, 8]);
    expect(cursors[1]).toBe("b:7");
  });
  it("hub requests send the bearer token and never X-API-Key", async () => {
    const seen: { auth: string | null; key: string | null }[] = [];
    const ctl = new AbortController();
    const f: typeof fetch = async (input, init) => {
      const req = new Request(input as string, init);
      seen.push({ auth: req.headers.get("authorization"), key: req.headers.get("x-api-key") });
      return sse(`id: b:1\ndata: {"type":"kb.changed","id":1,"at":"2026-10-29T00:00:00.000Z","entryIds":["e"]}\n\n`);
    };
    const c = new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid", token: "tok123" }, fetch: f });
    for await (const _ev of c.watchHubEvents({ signal: ctl.signal })) ctl.abort();
    expect(seen[0]).toEqual({ auth: "Bearer tok123", key: null });
  });
  it("a busy refusal is retried (no limit) and then succeeds", async () => {
    let calls = 0;
    const ctl = new AbortController();
    const f: typeof fetch = async () => {
      calls++;
      if (calls <= 8) return Response.json({ code: "busy", message: "too many open event streams", retryable: true }, { status: 409 });
      return sse(`id: b:1\ndata: {"type":"kb.changed","id":1,"at":"2026-10-29T00:00:00.000Z","entryIds":["e"]}\n\n`);
    };
    const c = new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid" }, fetch: f, retryDelayMs: 1, maxStreamRetries: 2 });
    for await (const ev of c.watchHubEvents({ signal: ctl.signal })) {
      expect(ev.type).toBe("kb.changed");
      ctl.abort();
    }
    expect(calls).toBe(9); // more attempts than maxStreamRetries: hub events retry without a limit
  });
  it("an abort during backoff returns promptly", async () => {
    const ctl = new AbortController();
    const f: typeof fetch = async () => Response.json({ code: "busy", message: "busy", retryable: true }, { status: 409 });
    const c = new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid" }, fetch: f, retryDelayMs: 60_000 });
    const t0 = Date.now();
    setTimeout(() => ctl.abort(), 50);
    const got: unknown[] = [];
    for await (const ev of c.watchHubEvents({ signal: ctl.signal })) got.push(ev);
    expect(got).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  it("needs a hub", async () => {
    const c = new HttpConsoleClient({ baseUrl: "http://wolf.invalid", fetch: async () => new Response("") });
    await expect(c.watchHubEvents().next()).rejects.toBeInstanceOf(ProtocolError);
  });
});

describe("HttpConsoleClient watch through the hub", () => {
  it("the hub's closing error frame (link dropped) is a lost connection: watch reconnects from the last cursor instead of failing", async () => {
    const sse = (frames: string) => new Response(new TextEncoder().encode(frames), { headers: { "Content-Type": "text/event-stream" } });
    const ev = (id: number, type: string) => `id: b1:${id}\ndata: ${JSON.stringify({ type, id, threadId: "alpha/home", at: "2026-12-01T00:00:00.000Z", actor: { id: "alpha", kind: "wolf" }, turnId: "a", ...(type === "turn-end" ? { reason: "complete" } : {}), ...(type === "text-delta" ? { text: "x" } : {}) })}\n\n`;
    const cursors: Array<string | null> = [];
    const f: typeof fetch = async (input, init) => {
      cursors.push(new Request(input as string, init).headers.get("last-event-id"));
      if (cursors.length === 1) return sse(ev(1, "text-delta") + 'data: {"type":"error","code":"engine_error","message":"the link to host box dropped"}\n\n');
      return sse(ev(2, "turn-end"));
    };
    const c = new HttpConsoleClient({ baseUrl: "http://hub.invalid", hub: { baseUrl: "http://hub.invalid", token: "t", relay: true }, fetch: f, retryDelayMs: 1 });
    const got: number[] = [];
    for await (const e of c.watch("alpha/home")) got.push(e.id);
    expect(got).toEqual([1, 2]);
    expect(cursors).toEqual([null, "b1:1"]);
  });
});

describe("HttpConsoleClient hub work reads", () => {
  it("goes to the hub's /v1/work routes with the API key; other calls keep using baseUrl", async () => {
    const seen: { url: string; key: string | null }[] = [];
    const f: typeof fetch = async (input, init) => {
      const req = new Request(input as string, init);
      seen.push({ url: req.url, key: req.headers.get("authorization") });
      if (req.url.includes("/record")) return Response.json({ id: "work-x-1234567", title: "T", kind: "task", stage: "plan", plan: "p", record: "" });
      return Response.json({ items: [{ id: "work-x-1234567", title: "T", kind: "task", stage: "plan", domain: "x", dependsOn: [] }], next: null });
    };
    const c = new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid/", token: "sekret" }, fetch: f });
    expect((await c.listWork("any", { domain: "x y", graduated: true })).items).toHaveLength(1);
    expect((await c.getWorkRecord("any", "work-x-1234567")).title).toBe("T");
    expect(seen.map((s) => s.url)).toEqual(["http://hub.invalid/v1/work?domain=x%20y&graduated=true", "http://hub.invalid/v1/work/work-x-1234567/record"]);
    expect(seen.every((s) => s.key === "Bearer sekret")).toBe(true);
  });
  it("sends no credentials without a token, and never X-API-Key or X-Wolfpack-Actor", async () => {
    const seen: (string | null)[][] = [];
    const f: typeof fetch = async (input, init) => {
      const h = new Request(input as string, init).headers;
      seen.push([h.get("authorization"), h.get("x-api-key"), h.get("x-wolfpack-actor")]);
      return Response.json({ items: [], next: null });
    };
    await new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid" }, fetch: f }).listWork("w", { domain: "x" });
    await new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid", token: "t" }, fetch: f }).listWork("w", { domain: "x" });
    expect(seen).toEqual([[null, null, null], ["Bearer t", null, null]]);
  });
  it("maps a hub not_found envelope to NotFoundError", async () => {
    const f: typeof fetch = async () => Response.json({ code: "not_found", message: "work item w", retryable: false }, { status: 404 });
    const c = new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid" }, fetch: f });
    await expect(c.getWorkRecord("any", "work-x-1234567")).rejects.toBeInstanceOf(NotFoundError);
  });
  it("hub start is PUT /hold and release is DELETE /hold, and a conflict envelope keeps its details on the ProtocolError", async () => {
    const seen: string[] = [];
    const f: typeof fetch = async (u, init) => {
      seen.push(`${init?.method} ${String(u)}`);
      return Response.json({ code: "conflict", message: "already claimed: w is held by w1", retryable: false, details: { holder: "w1" } }, { status: 409 });
    };
    const c = new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid" }, fetch: f });
    const e = await c.claimWork("work-x-1234567").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProtocolError);
    expect((e as ProtocolError).code).toBe("conflict");
    expect((e as ProtocolError).details).toEqual({ holder: "w1" });
    await c.releaseWork("work-x-1234567").catch(() => undefined);
    expect(seen).toEqual(["PUT http://hub.invalid/v1/work/work-x-1234567/hold", "DELETE http://hub.invalid/v1/work/work-x-1234567/hold"]);
  });
  it("claimWork / releaseWork send {wolf} as a JSON body when given, and no body otherwise", async () => {
    const seen: { url: string; body: unknown; ct: string | null }[] = [];
    const f: typeof fetch = async (u, init) => {
      seen.push({ url: String(u), body: init?.body, ct: new Headers(init?.headers).get("content-type") });
      return Response.json({ code: "conflict", message: "x", retryable: false }, { status: 409 });
    };
    const c = new HttpConsoleClient({ baseUrl: "http://wolf.invalid", hub: { baseUrl: "http://hub.invalid", token: "t" }, fetch: f });
    await c.claimWork("work-x-1234567", "wolf-a").catch(() => undefined);
    await c.releaseWork("work-x-1234567", "wolf-a").catch(() => undefined);
    await c.claimWork("work-x-1234567").catch(() => undefined);
    expect(seen.map((s) => [s.url.split("/").pop(), s.body, s.ct])).toEqual([
      ["hold", '{"wolf":"wolf-a"}', "application/json"],
      ["hold", '{"wolf":"wolf-a"}', "application/json"],
      ["hold", undefined, null],
    ]);
  });
  it("without a hub, work reads still use the wolf-scoped routes", async () => {
    const c = make();
    await expect(c.listWork("howler", { domain: "x" })).rejects.toBeInstanceOf(ProtocolError); // stub: no Work API
  });
});

describe("v1 error envelope (decision 0106)", () => {
  const env = (code: string, details?: Record<string, string>) => ({ error: { code, message: "m", ...(details ? { details } : {}), requestId: "r1" } });
  const failWith = (status: number, body: unknown) =>
    new HttpConsoleClient({ baseUrl: "http://wolf.test", fetch: async () => Response.json(body, { status }), retryDelayMs: 5, requestTimeoutMs: 1000 }).listWolves().then(() => null, (e: unknown) => e);

  it("keeps a v1 code the legacy table does not know, and retries only the retryable ones", async () => {
    expect(await failWith(429, env("rate_limited"))).toMatchObject({ code: "rate_limited", retryable: true });
    expect(await failWith(412, env("precondition_failed"))).toMatchObject({ code: "precondition_failed", retryable: false });
    expect(await failWith(422, env("not_ready"))).toMatchObject({ code: "not_ready", retryable: false });
  });

  it("restores the legacy code from details.reason, with the old retryable value", async () => {
    for (const reason of ["request_forbidden", "memory_busy", "thread_running", "request_pending"]) {
      const v1 = { request_forbidden: "forbidden", memory_busy: "busy", thread_running: "busy", request_pending: "conflict" }[reason]!;
      const err = await failWith(409, env(v1, { reason }));
      expect(err, reason).toMatchObject({ code: reason, retryable: false });
    }
  });
});
