import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { ATTACHMENT_NAME_HEADER, NO_SDK_OP_ROUTE_KEYS, V1_ROUTES } from "@wolfpack/protocol";
import { V1ClientError, createV1Client } from "../index.js";
import { ops as V1_OPS } from "./ops.js";

// Plain stand-ins for Response (a real Node Response needs Buffer; browser-safety runs without Node globals).
interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}
function stub(status: number, body: unknown, headers: Record<string, string> = {}): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (input: unknown, init?: RequestInit) => {
    sent.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: init?.headers as Record<string, string>,
      ...(init?.body ? { body: String(init.body) } : {}),
    });
    return { ok: status < 300, status, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null }, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  return { fetch: f, sent };
}
/** Answers the n-th request with the n-th [status, body]; the last pair repeats. */
function seq(...answers: [number, unknown][]): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (input: unknown, init?: RequestInit) => {
    const [status, body] = answers[Math.min(sent.length, answers.length - 1)]!;
    sent.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: init?.headers as Record<string, string>,
      ...(init?.body ? { body: String(init.body) } : {}),
    });
    return { ok: status < 300, status, headers: { get: () => null }, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  return { fetch: f, sent };
}
const make = (s: ReturnType<typeof stub>) => createV1Client({ baseUrl: "http://hub/", token: "tok", fetch: s.fetch });

const KEY = (r: { method: string; path: string }) => `${r.method} ${r.path}`;

describe("SSE methods are typed as async generators", () => {
  it("events.stream and threads.stream return an AsyncGenerator; JSON routes return a Promise", () => {
    const c = createV1Client({
      baseUrl: "http://hub",
      fetch: (async () => {
        throw new Error("unused");
      }) as unknown as typeof fetch,
    });
    expectTypeOf(c.events.stream).returns.toExtend<AsyncGenerator<unknown>>();
    expectTypeOf(c.threads.stream).returns.toExtend<AsyncGenerator<unknown>>();
    expectTypeOf(c.wolves.list).returns.toExtend<Promise<unknown>>();
  });
});

describe("route -> method registry", () => {
  it("every V1 route has exactly one SDK method and every method names a real route", () => {
    const keys = Object.values(V1_OPS).flatMap((g) => Object.values(g).map(KEY));
    expect(V1_ROUTES.length).toBeGreaterThan(0);
    // The loose routes in NO_SDK_OP_ROUTE_KEYS serve old clients and the wolf hosts only; the SDK has no ops for them.
    const own = V1_ROUTES.map(KEY).filter((k) => !NO_SDK_OP_ROUTE_KEYS.has(k));
    expect([...keys].sort()).toEqual(own.sort());
    expect(keys.length + NO_SDK_OP_ROUTE_KEYS.size).toBe(V1_ROUTES.length);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("v1 request core", () => {
  it("reads a stream's `freshQuery` again before every connection attempt", async () => {
    const urls: string[] = [];
    const f = (async (input: unknown) => {
      urls.push(String(input));
      return new Response(urls.length === 1 ? 'id: a:1\ndata: {"type":"turn-start"}\n\n' : "data: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;
    const c = createV1Client({ baseUrl: "http://hub", fetch: f, streamRetryBaseMs: 1 });
    const held = ["entry-4", "entry-2"];
    for await (const _ of c.threads.stream({ path: { id: "w/home" } }, { freshQuery: () => ({ since: held.shift() }) })) void _;
    expect(urls).toEqual(["http://hub/v1/threads/w%2Fhome/stream?since=entry-4", "http://hub/v1/threads/w%2Fhome/stream?since=entry-2"]);
  });

  it("fills and encodes path params, serialises the query and sends Bearer, version and client headers", async () => {
    const s = stub(200, { items: [], next: null });
    await make(s)
      .threads.get({ path: { id: "a/b" }, query: { limit: 5 } })
      .catch(() => undefined);
    expect(s.sent[0]!.url).toBe("http://hub/v1/threads/a%2Fb?limit=5");
    expect(s.sent[0]!.headers.Authorization).toBe("Bearer tok");
    expect(s.sent[0]!.headers["X-Protocol-Version"]).toBeDefined();
    expect(s.sent[0]!.headers["X-Wolfpack-Client"]).toMatch(/^wolfpack-client\//);
  });

  // Ported from the retired headers.test.ts: the same three token modes and the client-id check, now on the v1 client.
  const kinds = async (c: ReturnType<typeof createV1Client>): Promise<void> => {
    const ignore = () => undefined;
    await c.wolves.list().catch(ignore);
    await c.threads.submit({ path: { id: "w/home" }, body: { input: "hi" } } as never).catch(ignore);
    await c.attachments
      .uploadToThread({ path: { id: "w/home" } } as never, new Uint8Array([1]) as never, { mimeType: "image/png", name: "a.png" } as never)
      .catch(ignore);
    await c.attachments.bytes({ path: { id: "w/home", attachmentId: "a1" } } as never).catch(ignore);
    await c.threads
      .stream({ path: { id: "w/home" } })
      .next()
      .catch(ignore);
  };
  const seenHeaders = (): { fetch: typeof fetch; seen: Array<Record<string, string | null>> } => {
    const seen: Array<Record<string, string | null>> = [];
    const f = (async (_i: unknown, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      seen.push({
        authorization: h.get("authorization"),
        version: h.get("x-protocol-version"),
        client: h.get("x-wolfpack-client"),
        apiKey: h.get("x-api-key"),
      });
      return new Response("", { status: 500 });
    }) as typeof fetch;
    return { fetch: f, seen };
  };

  it("every request kind sends Bearer, X-Protocol-Version and X-Wolfpack-Client, and never X-API-Key", async () => {
    const { fetch, seen } = seenHeaders();
    await kinds(createV1Client({ baseUrl: "http://hub.test", token: "tok-h", client: "wolfpack-cli/1.2.3", fetch, streamRetryBaseMs: 1 }));
    expect(seen.length).toBeGreaterThanOrEqual(5);
    for (const s of seen) expect(s).toEqual({ authorization: "Bearer tok-h", version: "1", client: "wolfpack-cli/1.2.3", apiKey: null });
  });

  it("without a token no Authorization is sent, the default client id is wolfpack-client/<semver>, and a malformed one is refused at construction", async () => {
    const { fetch, seen } = seenHeaders();
    await kinds(createV1Client({ baseUrl: "http://hub.test", fetch, streamRetryBaseMs: 1 }));
    expect(seen.every((s) => s.authorization === null && s.apiKey === null && /^wolfpack-client\/\d+\.\d+\.\d+/.test(s.client ?? ""))).toBe(true);
    expect(() => createV1Client({ baseUrl: "http://hub.test", client: "not a client id" })).toThrow("name/semver");
  });

  it("rejects a body that does not match the route schema before sending", async () => {
    const s = stub(200, {});
    await expect(make(s).identity.pair({ body: { nope: 1 } as never })).rejects.toMatchObject({ code: "invalid_local" });
    expect(s.sent).toHaveLength(0);
  });

  it("a response that does not match the route schema is a bad_response error", async () => {
    const s = stub(200, { revoked: "yes" });
    await expect(make(s).identity.revokeToken({ path: { id: "d1" } })).rejects.toMatchObject({ code: "bad_response" });
  });

  it("wolves.list reads the hub's rich pack-backed items directly; the legacy wolves array rides along", async () => {
    const row = {
      id: "ranger",
      name: "ranger",
      machine: "acme",
      host: "acme",
      state: "online",
      status: "online",
      budget: { mode: "none" },
      roles: { demo: "reader" },
      librarian: false,
      kbReadable: true,
    };
    const wolves = stub(200, { items: [row], next: null, wolves: [{ id: "ranger", name: "ranger", host: "acme", status: "online" }] });
    expect((await make(wolves).wolves.list()).items).toEqual([row]);
  });

  it("a v1 envelope keeps its requestId; a flat body is a generic server_error", async () => {
    const legacy = stub(401, { code: "unauthorized", message: "no token", retryable: false });
    await expect(make(legacy).work.list({ query: { workspace: "d" } })).rejects.toMatchObject({ code: "server_error", status: 401 });
    const v1 = stub(404, { error: { code: "not_found", message: "gone", requestId: "r-1" } });
    const err = await make(v1)
      .work.list({ query: { workspace: "d" } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(V1ClientError);
    expect(err).toMatchObject({ code: "not_found", requestId: "r-1" });
  });

  it("a v1 route is sent to its own path with its body and query", async () => {
    const get = stub(500, {});
    await make(get)
      .wolves.restart({ path: { name: "ranger" } })
      .catch(() => undefined);
    expect(get.sent[0]).toMatchObject({ method: "POST", url: "http://hub/v1/wolves/ranger/settings/restart" });
    const list = stub(200, { items: [], next: null });
    expect(await make(list).threads.list({ query: { wolf: "ranger" } })).toEqual({ items: [], next: null });
    expect(list.sent[0]!.url).toBe("http://hub/v1/threads?wolf=ranger");
    const create = stub(500, {});
    await make(create)
      .threads.create({ body: { kind: "feature", wolf: "ranger", workItemId: "w1" } })
      .catch(() => undefined);
    expect(create.sent[0]).toMatchObject({ method: "POST", url: "http://hub/v1/threads" });
    expect(JSON.parse(create.sent[0]!.body!)).toMatchObject({ wolf: "ranger" });
  });

  it("the thread stream yields each SSE frame's JSON and stops at [DONE]", async () => {
    const enc = new TextEncoder().encode('id: 1\ndata: {"n":1}\n\nid: 2\ndata: {"n":2}\n\ndata: [DONE]\n\n');
    let sent = false;
    const body = { getReader: () => ({ read: async () => (sent ? { done: true, value: undefined } : ((sent = true), { done: false, value: enc })) }) };
    const f = (async () => ({ ok: true, status: 200, headers: { get: () => null }, body })) as unknown as typeof fetch;
    const c = createV1Client({ baseUrl: "http://hub", fetch: f });
    const got: unknown[] = [];
    for await (const e of c.threads.stream({ path: { id: "w/t" } })) got.push(e);
    expect(got).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("threads.abort without a body sends the empty v1 body (the route body is optional)", async () => {
    const s = stub(200, { ok: true });
    expect(await make(s).threads.abort({ path: { id: "t1" } })).toEqual({ ok: true });
    expect(s.sent[0]).toMatchObject({ method: "POST", url: "http://hub/v1/threads/t1/abort", body: "{}" });
  });

  it("a Retry-After header reaches the typed error", async () => {
    const s = stub(429, { error: { code: "rate_limited", message: "slow", requestId: "r" } }, { "retry-after": "7" });
    const err = await make(s)
      .work.list({ query: { workspace: "d" } })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "rate_limited", status: 429, headers: { "retry-after": "7" } });
  });

  it("a request that fails the route schema locally is invalid_local with no status", async () => {
    const err = await make(stub(200, {}))
      .identity.pair({ body: { nope: 1 } as never })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "invalid_local" });
    expect((err as V1ClientError).status).toBeUndefined();
  });

  it("a request slower than requestTimeoutMs is a typed timeout error", async () => {
    const f = ((_: unknown, init?: RequestInit) =>
      new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))))) as unknown as typeof fetch;
    const c = createV1Client({ baseUrl: "http://hub", fetch: f, requestTimeoutMs: 10 });
    await expect(c.work.list({ query: { workspace: "d" } })).rejects.toMatchObject({ code: "timeout" });
  });
});

describe("route payloads (literal hub answers)", () => {
  const item = { id: "Ab1", title: "T", kind: "task", stage: "todo", domain: "wolfpack" };

  it("work.create sends one item as an object and several as an array, to the hub path, and accepts either answer shape", async () => {
    const body = { kind: "task", domain: "wolfpack", title: "T", assignee: "ranger" } as const;
    const one = stub(201, { id: "Ab1", item });
    await make(one).work.create({ body });
    expect(one.sent[0]).toMatchObject({ method: "POST", url: "http://hub/v1/work" });
    expect(JSON.parse(String(one.sent[0]!.body))).toEqual(body);
    const many = stub(201, { items: [{ item }, { item }] });
    await make(many).work.create({ body: [body, body] });
    expect(JSON.parse(String(many.sent[0]!.body))).toEqual([body, body]);
  });

  it("work.list sends its v1 query to the hub unchanged, which filters and pages", async () => {
    const a = { ...item, id: "a", dependsOn: [] };
    const s = stub(200, { items: [a], next: "a" });
    const out = (await make(s).work.list({ query: { workspace: "wolfpack", stage: "todo", limit: 1, cursor: "0" } })) as {
      items: { id: string }[];
      next: string | null;
    };
    const url = new URL(s.sent[0]!.url);
    expect(url.pathname).toBe("/v1/work");
    expect(Object.fromEntries(url.searchParams)).toEqual({ workspace: "wolfpack", stage: "todo", limit: "1", cursor: "0" });
    expect(out).toEqual({ items: [a], next: "a" });
  });

  it("pack writes send If-Match; a stale pack etag surfaces as a PreconditionFailedError carrying the current etag", async () => {
    const s = stub(412, { error: { code: "precondition_failed", message: "stale", details: { etag: '"e.4"' }, requestId: "r" } });
    const err = await make(s)
      .wolves.update({ path: { name: "alpha" }, body: { roles: {} } }, { ifMatch: '"e.3"' })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "precondition_failed", details: { etag: '"e.4"' } });
    expect(s.sent[0]).toMatchObject({ method: "PATCH", url: "http://hub/v1/wolves/alpha", headers: { "If-Match": '"e.3"' } });
  });

  it("prompt reset sends DELETE with If-Match and a refused placeholder edit keeps its details", async () => {
    const view = { id: "memory.consolidate-system", group: "Memory", label: "L", editable: true, text: "t", source: "default", etag: "h1" };
    const s = stub(200, view);
    expect(await make(s).wolves.resetPrompt({ path: { name: "ranger", id: "memory.consolidate-system" } }, { ifMatch: "h0" })).toMatchObject({
      source: "default",
    });
    expect(s.sent[0]).toMatchObject({ method: "DELETE", url: "http://hub/v1/wolves/ranger/prompts/memory.consolidate-system", headers: { "If-Match": "h0" } });
    const bad = stub(400, {
      error: { code: "invalid_request", message: "placeholders", details: { kind: "placeholder", missing: ["a"], unknown: ["b"] }, requestId: "r" },
    });
    const err = await make(bad)
      .wolves.putPrompts({ path: { name: "ranger", id: "memory.consolidate-system" }, body: { text: "x" } }, { ifMatch: "h0" })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "invalid_request", details: { kind: "placeholder", missing: ["a"], unknown: ["b"] } });
  });

  it("a skill create sends If-None-Match: * on the PUT", async () => {
    const view = { id: "notes", name: "notes", description: "d", source: "wolf", etag: "h1", text: "t" };
    const s = stub(200, view);
    expect(await make(s).wolves.putSkill({ path: { name: "ranger", id: "notes" }, body: { text: "t" } }, { ifNoneMatch: "*" })).toEqual(view);
    expect(s.sent[0]).toMatchObject({ method: "PUT", url: "http://hub/v1/wolves/ranger/skills/notes", headers: { "If-None-Match": "*" } });
  });

  it("health.get passes a service's own health fields through (workerd: wolves, kb)", async () => {
    const body = { ok: true, service: "workerd", wolves: [{ name: "w", state: "running" }], kb: {} };
    expect(await make(stub(200, body)).health.get()).toEqual(body);
  });

  it("threads.get: the hub's thread detail keeps its transcript, and no limit is invented", async () => {
    const detail = { id: "t1", wolf: "ranger", kind: "home", title: "Home", messages: [], busy: false, lastEventId: 0 };
    const s = stub(200, detail);
    expect(await make(s).threads.get({ path: { id: "t1" } })).toEqual(detail);
    expect(s.sent[0]!.url).toBe("http://hub/v1/threads/t1");
  });

  it("threads.get pages earlier messages with before, and threads.context reads the context stats", async () => {
    const detail = { id: "t1", wolf: "ranger", kind: "home", title: "Home", messages: [], busy: false, lastEventId: 0, hasMore: false };
    const s = stub(200, detail);
    await make(s).threads.get({ path: { id: "t1" }, query: { limit: 20, before: "m9" } });
    expect(s.sent[0]!.url).toBe("http://hub/v1/threads/t1?limit=20&before=m9");
    const ctx = { tokens: 1200, window: 200000, compactions: { count: 1 }, compacting: false };
    const c = stub(200, ctx);
    expect(await make(c).threads.context({ path: { id: "t1" } })).toEqual(ctx);
    expect(c.sent[0]!.url).toBe("http://hub/v1/threads/t1/context");
  });

  it("threads.update: settings and closed go in one PATCH, the answer is the summary", async () => {
    const sum = { id: "t1", wolf: "ranger", kind: "home", title: "Home", closed: true };
    const s = stub(200, { ...sum, settings: { tier: "smart", autoShip: false } });
    expect(await make(s).threads.update({ path: { id: "t1" }, body: { tier: "smart", closed: true } })).toMatchObject(sum);
    expect(s.sent.map((x) => `${x.method} ${x.url}`)).toEqual(["PATCH http://hub/v1/threads/t1"]);
    expect(JSON.parse(s.sent[0]!.body!)).toEqual({ tier: "smart", closed: true });
  });

  it("threads.setFocus: PUT /focus is served natively (no unavailable answer)", async () => {
    const s = stub(200, { workspace: "acme", itemId: "work-acme-T1" });
    expect(await make(s).threads.setFocus({ path: { id: "t1" }, body: { workspace: "acme", itemId: "work-acme-T1" } })).toEqual({
      workspace: "acme",
      itemId: "work-acme-T1",
    });
    expect(s.sent.map((x) => `${x.method} ${x.url}`)).toEqual(["PUT http://hub/v1/threads/t1/focus"]);
  });

  it("threads.children and the card answer/skip routes answer the v1 shapes", async () => {
    const t = { id: "t1", wolf: "ranger", kind: "subagent", title: "scout", parentThreadId: "t0" };
    // wolfd answers the v1 page (dbGLqeS); the hub relays it as is, cursor included.
    expect(await make(stub(200, { items: [t], next: "t1" })).threads.children({ path: { id: "t0" } })).toEqual({ items: [t], next: "t1" });
    const ack = { disposition: "queued", messageId: "m" };
    expect(await make(stub(200, ack)).threads.answerCard({ path: { id: "t1", callId: "c" }, body: { answers: {} } })).toEqual(ack);
    expect(await make(stub(200, ack)).threads.skipCard({ path: { id: "t1", callId: "c" } })).toEqual(ack);
  });

  it("the paged-ask ops call the five card routes and return the shapes wolfd answers", async () => {
    const card = {
      callId: "c",
      threadId: "t1",
      card: { tool: "ask", fields: [{ id: "q1", kind: "free", label: "Name?" }] },
      raisedAt: "2026-12-03T10:00:00.000Z",
      pageIndex: 1,
      reached: 1,
      pageAnswers: { q1: { value: "a" } },
    };
    const p = { id: "t1", callId: "c" };
    const s = stub(200, card);
    expect((await make(s).threads.getCard({ path: p })).pageIndex).toBe(1);
    const saved = stub(200, { accepted: true });
    const c = make(saved);
    expect(await c.threads.saveCardPage({ path: { ...p, page: "0" }, body: { answers: { q1: { value: "a" } }, goto: 1 } })).toEqual({ accepted: true });
    expect(await c.threads.putCardNote({ path: p, body: { text: "n" } })).toEqual({ accepted: true });
    expect(await c.threads.bindCardText({ path: { ...p, qid: "q1" }, body: { text: "t" } })).toEqual({ accepted: true });
    expect(await make(stub(200, { disposition: "started", messageId: "m" })).threads.submitCard({ path: p, body: { stepsKey: "k" } })).toMatchObject({
      disposition: "started",
    });
    expect(s.sent.map((x) => `${x.method} ${x.url}`)).toEqual(["GET http://hub/v1/threads/t1/cards/c"]);
    expect(saved.sent.map((x) => `${x.method} ${x.url}`)).toEqual([
      "PUT http://hub/v1/threads/t1/cards/c/pages/0/draft",
      "PUT http://hub/v1/threads/t1/cards/c/note",
      "POST http://hub/v1/threads/t1/cards/c/questions/q1/text",
    ]);
  });
});

describe("route payloads: the remaining systems (literal hub answers)", () => {
  it("presence.get and presence.setConsole call the native presence routes", async () => {
    const snap = { machines: [], wolves: [], consoles: [], hub: { machine: "alpha", entry: { machine: "alpha", kind: "hubd", id: "hubd" } } };
    const s = stub(200, snap);
    expect(await make(s).presence.get()).toEqual(snap);
    expect(s.sent[0]).toMatchObject({ method: "GET", url: "http://hub/v1/presence" });
    const p = stub(200, { ok: true });
    expect(await make(p).presence.setConsole({ path: { id: "console" }, body: { machine: "alpha", version: "0.1.2" } })).toEqual({ ok: true });
    expect(p.sent[0]).toMatchObject({ method: "PUT", url: "http://hub/v1/presence/consoles/console" });
    expect(JSON.parse(p.sent[0]!.body!)).toEqual({ machine: "alpha", version: "0.1.2" });
  });

  it("activity.presence and activity.history call the native activity routes, history forwards its filter keys and cursor (work-wolfpack-Oc7PlBj)", async () => {
    const snap = { v: 1, pack: "p", at: 1000, wolves: [], threads: [], subagents: [], owner: [] };
    const s = stub(200, snap);
    expect(await make(s).activity.presence()).toEqual(snap);
    expect(s.sent[0]).toMatchObject({ method: "GET", url: "http://hub/v1/activity/presence" });
    const h = stub(200, { items: [], next: "c2" });
    expect(await make(h).activity.history({ query: { verb: "shipped", workspace: "wolfpack", since: 5, cursor: "c1", limit: 20 } })).toEqual({
      items: [],
      next: "c2",
    });
    const url = new URL(h.sent[0]!.url);
    expect(url.pathname).toBe("/v1/activity/history");
    expect(Object.fromEntries(url.searchParams)).toEqual({ verb: "shipped", workspace: "wolfpack", since: "5", cursor: "c1", limit: "20" });
  });

  it("kb.activity forwards domain, since and limit (the route's query schema accepts since)", async () => {
    const s = stub(200, { changes: { domains: [] } });
    await make(s)
      .kb.activity({ query: { domain: "wolfpack", since: "2026-12-19T10:00:00.000Z", limit: 200 } })
      .catch((e) => {
        if (!String(e).includes("response")) throw e;
      });
    expect(Object.fromEntries(new URL(s.sent[0]!.url).searchParams)).toEqual({ domain: "wolfpack", since: "2026-12-19T10:00:00.000Z", limit: "200" });
  });

  it("memory reads are sent unchanged to the v1 wolf path; topics and observations forward limit and cursor in the query", async () => {
    const sentTo = (s: { sent: Sent[] }) => {
      const u = new URL(s.sent[0]!.url);
      return { path: u.pathname, query: Object.fromEntries(u.searchParams) };
    };
    const s = stub(200, { state: "off", reason: "x", pool: null, sessionTopics: [], denTopics: [], lastPromote: null });
    await make(s).memory.status({ path: { name: "ranger" } });
    expect(sentTo(s)).toEqual({ path: "/v1/wolves/ranger/memory/status", query: {} });
    const t = stub(200, { topics: [], totalBytes: 0, capBytes: 1, retired: [] });
    await make(t).memory.topics({ path: { name: "ranger" }, query: { limit: 2, cursor: "2" } });
    expect(sentTo(t)).toEqual({ path: "/v1/wolves/ranger/memory/topics", query: { limit: "2", cursor: "2" } });
    const o = stub(200, { observations: [], total: 0 });
    await make(o).memory.observations({ path: { name: "ranger" }, query: { limit: 7, cursor: "c" } });
    expect(sentTo(o)).toEqual({ path: "/v1/wolves/ranger/memory/observations", query: { limit: "7", cursor: "c" } });
  });

  it("memory getTopic reads one topic and keepLocal PUTs the flag, both on the v1 wolf paths", async () => {
    const topic = { id: "t1", title: "T", summary: "s", updated: "", scope: "session", body: "b" };
    const s = stub(200, topic);
    await make(s).memory.getTopic({ path: { name: "ranger", id: "t1" }, query: { scope: "session" } });
    expect(`${s.sent[0]!.method} ${s.sent[0]!.url}`).toBe("GET http://hub/v1/wolves/ranger/memory/topics/t1?scope=session");
    const slash = stub(200, topic);
    await make(slash).memory.getTopic({ path: { name: "ranger", id: "a/b" }, query: { scope: "session" } });
    expect(slash.sent[0]!.url).toBe("http://hub/v1/wolves/ranger/memory/topics/a%2Fb?scope=session");
    const k = stub(200, { id: "t1", keepLocal: true });
    await make(k).memory.keepLocal({ path: { name: "ranger", id: "t1" }, body: { keepLocal: true } });
    expect(`${k.sent[0]!.method} ${k.sent[0]!.url}`).toBe("PUT http://hub/v1/wolves/ranger/memory/topics/t1/keep-local");
    expect(JSON.parse(k.sent[0]!.body!)).toEqual({ keepLocal: true });
  });

  it("memory settings and plan go straight to the v1 wolf paths, the plan with its page query", async () => {
    const live = { tokens: null, costUsd: null, costState: "ok" };
    const st = (value: unknown) => ({ value, default: value, source: "default", live });
    const view = {
      etag: "abc",
      observe: st(true),
      consolidate: { trigger: st("hybrid"), threshold: st(20000), interval: st("4h"), poolTarget: st(10000), maxTopics: st(40), send: st("changed+index") },
      record: { mode: st("append") },
      promote: { auto: st(false), dailyPass: true },
      extract: { onThreadEnd: st(false) },
      budget: { value: null, source: "pack" },
    };
    const plan = {
      generatedAt: "2026-12-02T10:00:00.000Z",
      wolf: "ranger",
      consolidate: {
        trigger: { mode: "hybrid", state: "idle", poolTokens: 0, threshold: 20000, nextTimerAt: null },
        input: { tokens: 0, templateTokens: 0, observationTokens: 0, fullTokens: 0, indexTokens: 0, marker: "none" },
        cost: { state: "pending", usd: null, model: null },
        topics: { items: [], next: null },
        attemptsMax: 3,
      },
      extract: null,
    };
    const s = seq([200, view], [200, { ...view, appliesOn: "restart" }], [200, plan]);
    await make(s).memory.settings({ path: { name: "ranger" } });
    await make(s).memory.updateSettings({ path: { name: "ranger" }, body: { consolidate: { threshold: 30000 } } });
    await make(s).memory.plan({ path: { name: "ranger" }, query: { limit: 5, cursor: "c1" } });
    expect(s.sent.map((x) => `${x.method} ${x.url}`)).toEqual([
      "GET http://hub/v1/wolves/ranger/memory/settings",
      "PATCH http://hub/v1/wolves/ranger/memory/settings",
      "GET http://hub/v1/wolves/ranger/memory/plan?limit=5&cursor=c1",
    ]);
    expect(JSON.parse(s.sent[1]!.body!)).toEqual({ consolidate: { threshold: 30000 } });
  });

  it("memory settings: the view carries the etag the PATCH needs as If-Match (missing is invalid_request, stale is precondition_failed)", async () => {
    const live = { tokens: null, costUsd: null, costState: "ok" };
    const st = (value: unknown) => ({ value, default: value, source: "default", live });
    const view = (etag: string) => ({
      etag,
      observe: st(true),
      consolidate: { trigger: st("hybrid"), threshold: st(20000), interval: st("4h"), poolTarget: st(10000), maxTopics: st(40), send: st("changed+index") },
      record: { mode: st("append") },
      promote: { auto: st(false), dailyPass: true },
      extract: { onThreadEnd: st(false) },
      budget: { value: null, source: "pack" },
    });
    // A stand-in for wolfd's rule: PATCH needs If-Match, and it must equal the etag of the last view wolfd answered.
    let current = "abc";
    const sent: Sent[] = [];
    const fake = (async (input: unknown, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const headers = (init?.headers ?? {}) as Record<string, string>;
      sent.push({ url: String(input), method, headers });
      const reply = (status: number, body: unknown) =>
        ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body }) as unknown as Response;
      if (String(input).endsWith("/memory/settings") && method === "PATCH") {
        const m = headers["If-Match"];
        if (m === undefined) return reply(400, { error: { code: "invalid_request", message: "If-Match is required", requestId: "r" } });
        if (m !== current) return reply(412, { error: { code: "precondition_failed", message: "stale", requestId: "r" } });
        current = "def";
        return reply(200, { ...view(current), appliesOn: "restart" });
      }
      return reply(200, view(current));
    }) as unknown as typeof fetch;
    const c = createV1Client({ baseUrl: "http://hub/", token: "tok", fetch: fake });
    const path = { name: "ranger" };
    const body = { observe: false };

    const v = await c.memory.settings({ path });
    expect(v.etag).toBe("abc");
    await expect(c.memory.updateSettings({ path, body })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(c.memory.updateSettings({ path, body }, { ifMatch: "old" })).rejects.toMatchObject({ code: "precondition_failed" });
    const done = await c.memory.updateSettings({ path, body }, { ifMatch: v.etag });
    expect(done.etag).toBe("def");
    expect(sent.filter((x) => x.method === "PATCH").at(-1)!.headers["If-Match"]).toBe("abc");
  });

  it("kb.listCommits asks the hub's own commit list with its query and answers the page as is", async () => {
    const commit = {
      commit: "alpha:1",
      domain: "alpha",
      at: "2026-12-01T10:00:00.000Z",
      message: "1 file changed",
      revisions: { from: 1, to: 1 },
      files: [{ path: "entries/kb-alpha-aaaaaaa.md", op: "create" }],
    };
    const s = stub(200, { items: [commit], next: "c1" });
    expect(await make(s).kb.listCommits({ query: { domain: "alpha", limit: 5 } })).toEqual({ items: [commit], next: "c1" });
    expect(s.sent[0]!.method).toBe("GET");
    expect(s.sent[0]!.url).toBe("http://hub/v1/kb/commits?domain=alpha&limit=5");
  });

  it("kb.search posts to the hub; kb.nearest answers its hits with source hub and never touches the mirror", async () => {
    const hit = { id: "e1", workspace: "w", title: "T", summary: "S", score: 0.8 };
    const s = stub(200, { hits: [hit], source: "hub" });
    const mirror = () => {
      throw new Error("mirror must not run");
    };
    const c = createV1Client({ baseUrl: "http://hub/", token: "tok", fetch: s.fetch, mirror });
    expect(await c.kb.nearest({ body: { query: "q", workspace: "w" } })).toEqual({ hits: [hit], source: "hub" });
    expect(s.sent[0]!.url).toBe("http://hub/v1/kb/search");
    expect(JSON.parse(s.sent[0]!.body!)).toEqual({ query: "q", workspace: "w", excludeAnchored: true });
  });

  it("kb.nearest falls back to the mirror when the hub is unreachable or 5xx, but not on 403 or 400", async () => {
    const mirrorHit = { id: "m1", workspace: "w", title: "M", summary: "", score: 0.4 };
    const mirror = () => [mirrorHit];
    const body = { body: { query: "q" } };
    const refused = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const down = createV1Client({ baseUrl: "http://hub/", fetch: refused, mirror });
    expect(await down.kb.nearest(body)).toEqual({ hits: [mirrorHit], source: "mirror" });
    const five = createV1Client({ baseUrl: "http://hub/", fetch: stub(503, { error: { code: "engine_error", message: "x", requestId: "r" } }).fetch, mirror });
    expect((await five.kb.nearest(body)).source).toBe("mirror");
    const slow = ((_u: unknown, init?: RequestInit) =>
      new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))))) as unknown as typeof fetch;
    const timeout = createV1Client({ baseUrl: "http://hub/", fetch: slow, mirror, requestTimeoutMs: 20 });
    expect((await timeout.kb.nearest(body)).source).toBe("mirror");
    const forbidden = createV1Client({
      baseUrl: "http://hub/",
      fetch: stub(403, { error: { code: "forbidden", message: "no", requestId: "r" } }).fetch,
      mirror,
    });
    await expect(forbidden.kb.nearest(body)).rejects.toMatchObject({ status: 403 });
    const bad = createV1Client({
      baseUrl: "http://hub/",
      fetch: stub(400, { error: { code: "invalid_request", message: "no", requestId: "r" } }).fetch,
      mirror,
    });
    await expect(bad.kb.nearest(body)).rejects.toMatchObject({ status: 400 });
  });

  it("contributions: create posts the typed body to the hub, and list reads the hub's page with the query unchanged", async () => {
    const created = stub(201, { id: "alpha.md", wolf: "ranger", duplicate: false });
    const body = {
      from: "ranger",
      denTopicId: "alpha",
      change: "create",
      contentHash: "h",
      prevHash: null,
      domainHint: "demo",
      summary: "s",
      submitted: "2026-12-01 10:00",
      body: "b",
    } as never;
    expect(await make(created).contributions.create({ body })).toMatchObject({ id: "alpha.md" });
    expect(created.sent[0]).toMatchObject({ url: "http://hub/v1/contributions", method: "POST" });
    const list = stub(200, { items: [{ id: "alpha-aaaaaaaaaa", workspace: "demo" }], next: "alpha-aaaaaaaaaa" });
    expect(await make(list).contributions.list({ query: { workspace: "demo", limit: 1 } })).toEqual({
      items: [{ id: "alpha-aaaaaaaaaa", workspace: "demo" }],
      next: "alpha-aaaaaaaaaa",
    });
    expect(list.sent[0]!.url).toBe("http://hub/v1/contributions?workspace=demo&limit=1");
  });

  it("workspace methods call the v1 routes and answer the typed view instead of unavailable", async () => {
    const list = stub(200, { items: [{ id: "ranger", name: "ranger", revision: 1 }], next: null });
    expect(await make(list).workspaces.list()).toEqual({ items: [{ id: "ranger", name: "ranger", revision: 1 }], next: null });
    expect(list.sent[0]).toMatchObject({ method: "GET", url: "http://hub/v1/workspaces" });
    const del = stub(200, { deleted: "ranger" });
    expect(await make(del).workspaces.delete({ path: { id: "ranger" } })).toEqual({ deleted: "ranger" });
    expect(del.sent[0]).toMatchObject({ method: "DELETE", url: "http://hub/v1/workspaces/ranger" });
    const made = stub(201, { id: "ranger", name: "ranger", revision: null, shape: null });
    await make(made).workspaces.create({ body: { name: "ranger" } });
    expect(made.sent[0]).toMatchObject({ method: "POST", url: "http://hub/v1/workspaces", body: JSON.stringify({ name: "ranger" }) });
  });

  it("workspace instructions methods call the doc routes with the revision body", async () => {
    const put = stub(200, { revision: 2 });
    expect(await make(put).workspaces.instructionsPut({ path: { id: "ranger", name: "testing" }, body: { text: "t", basedOnRevision: 1 } })).toEqual({
      revision: 2,
    });
    expect(put.sent[0]).toMatchObject({
      method: "PUT",
      url: "http://hub/v1/workspaces/ranger/instructions/testing",
      body: JSON.stringify({ text: "t", basedOnRevision: 1 }),
    });
    const list = stub(200, { instructions: null, standards: [] });
    await make(list).workspaces.instructionsList({ path: { id: "ranger" }, query: { text: "1" } });
    expect(list.sent[0]).toMatchObject({ method: "GET", url: "http://hub/v1/workspaces/ranger/instructions?text=1" });
    const del = stub(200, { revision: 3 });
    await make(del).workspaces.instructionsDelete({ path: { id: "ranger", name: "testing" }, query: { basedOnRevision: 2 } });
    expect(del.sent[0]).toMatchObject({ method: "DELETE", url: "http://hub/v1/workspaces/ranger/instructions/testing?basedOnRevision=2" });
  });

  it("prefs read and write the legacy routes unchanged", async () => {
    const put = stub(200, { value: { a: 1 } });
    expect(await make(put).prefs.put({ path: { key: "k" }, body: { value: { a: 1 } } })).toEqual({ value: { a: 1 } });
    expect(put.sent[0]).toMatchObject({ method: "PUT", url: "http://hub/v1/prefs/k" });
    expect(await make(stub(200, { value: null })).prefs.get({ path: { key: "k" } })).toEqual({ value: null });
  });

  it("machines.command sends the hub's body and answers a not-sent (409) or a timeout (504) as a result, not an error", async () => {
    const body = { kind: "key.set" as const, args: { slot: "anthropic" }, sealed: "v1.AAAA", id: "c-1" };
    const ran = stub(200, { id: "c-1", ok: true });
    expect(await make(ran).machines.command({ path: { id: "box" }, body })).toEqual({ id: "c-1", ok: true });
    expect(ran.sent[0]).toMatchObject({ method: "POST", url: "http://hub/v1/machines/box/commands", body: JSON.stringify(body) });
    expect(
      await make(stub(409, { id: "c-2", ok: false, code: "not_sent_offline", message: "offline" })).machines.command({
        path: { id: "box" },
        body: { kind: "wolves.restart" },
      }),
    ).toMatchObject({ ok: false, code: "not_sent_offline" });
    expect(
      await make(stub(504, { id: "c-3", ok: false, code: "timeout" })).machines.command({ path: { id: "box" }, body: { kind: "wolves.restart" } }),
    ).toMatchObject({ code: "timeout" });
    await expect(
      make(stub(403, { error: { code: "forbidden", message: "no", requestId: "r" } })).machines.command({
        path: { id: "box" },
        body: { kind: "wolves.restart" },
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("models.list reads GET /v1/models and answers the catalog; a row outside the schema is refused", async () => {
    const catalog = { models: [{ provider: "anthropic", id: "m1", label: "M One", contextWindow: 1000, default: true }], source: "builtin" };
    const ok = stub(200, catalog);
    // An older hub sends no kind or codingChat: readers default them (chat, coding) and strip keys they do not know.
    expect(await make(ok).models.list()).toEqual({ ...catalog, models: [{ ...catalog.models[0], kind: "chat", codingChat: true }] });
    expect(ok.sent[0]).toMatchObject({ method: "GET", url: "http://hub/v1/models" });
    // A kind from a newer hub is dropped, never offered.
    const future = stub(200, { models: [...catalog.models, { provider: "x", id: "v1", label: "V", kind: "video" }], source: "builtin" });
    expect((await make(future).models.list()).models.map((m) => m.id)).toEqual(["m1"]);
    await expect(make(stub(200, { models: [{ provider: "anthropic", id: "m1" }], source: "builtin" })).models.list()).rejects.toThrow();
  });
});

/** A fetch whose n-th connection delivers the n-th script: SSE text chunks, then either a clean end or a dropped connection. */
function sseFetch(...conns: ({ chunks: string[]; drop?: boolean } | { status: number })[]): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (input: unknown, init?: RequestInit) => {
    const c = conns[Math.min(sent.length, conns.length - 1)]!;
    sent.push({ url: String(input), method: init?.method ?? "GET", headers: init?.headers as Record<string, string> });
    if ("status" in c)
      return {
        ok: false,
        status: c.status,
        headers: { get: () => null },
        json: async () => ({ error: { code: c.status === 401 ? "unauthenticated" : "engine_error", message: "no", requestId: "r" } }),
      } as unknown as Response;
    const queue = [...c.chunks];
    const body = {
      getReader: () => ({
        read: async () => {
          if (init?.signal?.aborted) throw new Error("aborted");
          const next = queue.shift();
          if (next !== undefined) return { done: false, value: new TextEncoder().encode(next) };
          if (c.drop) throw new Error("connection reset");
          return { done: true, value: undefined };
        },
      }),
    };
    return { ok: true, status: 200, headers: { get: () => null }, body } as unknown as Response;
  }) as unknown as typeof fetch;
  return { fetch: f, sent };
}
const mkStream = (s: { fetch: typeof fetch }) => createV1Client({ baseUrl: "http://hub", fetch: s.fetch, streamRetryBaseMs: 1 });

describe("events stream", () => {
  const wc = (id: number, domain?: string) =>
    `id: b:${id}\ndata: ${JSON.stringify({ type: "work.changed", id, at: "t", itemId: "i", event: "e", ...(domain ? { domain } : {}) })}\n\n`;

  it("advances Last-Event-ID on id-only keepalive frames without yielding them, and ignores comment keepalives", async () => {
    const s = sseFetch({ chunks: [wc(1), ": ping\n\n", "id: b:7\n\n"], drop: true }, { chunks: [wc(8)] });
    const ctl = new AbortController();
    const got: { id: number }[] = [];
    for await (const e of mkStream(s).events.stream(undefined, { signal: ctl.signal })) {
      got.push(e as unknown as { id: number });
      if (got.length === 2) ctl.abort();
    }
    expect(got.map((e) => e.id)).toEqual([1, 8]);
    expect(s.sent[1]!.headers["Last-Event-ID"]).toBe("b:7");
  });

  it("reports each frame id to onEventId and starts from a caller's lastEventId", async () => {
    const s = sseFetch({ chunks: [wc(1), "id: b:7\n\n", wc(8)] });
    const ids: string[] = [];
    const ctl = new AbortController();
    let n = 0;
    for await (const _ of mkStream(s).events.stream(undefined, { signal: ctl.signal, lastEventId: "b:0", onEventId: (id) => ids.push(id) }))
      if (++n === 2) ctl.abort();
    expect(ids).toEqual(["b:1", "b:7", "b:8"]);
    expect(s.sent[0]!.headers["Last-Event-ID"]).toBe("b:0");
  });

  const pa = `data: ${JSON.stringify({ type: "pack.activity", at: "t", event: { v: 1, verb: "thread-active" } })}\n\n`;

  it("asks the hub for activity frames with activity=1 and passes pack.activity frames through a types filter", async () => {
    const s = sseFetch({ chunks: [wc(1), pa] });
    const ctl = new AbortController();
    const got: { type: string }[] = [];
    for await (const e of mkStream(s).events.stream({ query: { types: "work.*", activity: "1" } }, { signal: ctl.signal })) {
      got.push(e as unknown as { type: string });
      if (got.length === 2) ctl.abort();
    }
    expect(new URL(s.sent[0]!.url).searchParams.get("activity")).toBe("1");
    expect(got.map((e) => e.type)).toEqual(["work.changed", "pack.activity"]);
  });

  it("sends the types, workspace and no activity query to the hub, which does the filtering", async () => {
    const s = sseFetch({ chunks: [wc(2)] });
    const ctl = new AbortController();
    for await (const _ of mkStream(s).events.stream({ query: { types: "work.*", workspace: "a" } }, { signal: ctl.signal })) ctl.abort();
    const q = new URL(s.sent[0]!.url).searchParams;
    expect([q.get("types"), q.get("workspace"), q.has("activity")]).toEqual(["work.*", "a", false]);
  });

  it("a stream error that is not transient (401) is thrown, not retried", async () => {
    const s = sseFetch({ status: 401 });
    await expect(
      (async () => {
        for await (const _ of mkStream(s).events.stream()) {
          /* none */
        }
      })(),
    ).rejects.toMatchObject({ code: "unauthenticated" });
    expect(s.sent).toHaveLength(1);
  });

  it("an aborted signal ends the stream quietly", async () => {
    const s = sseFetch({ chunks: [wc(1)], drop: true });
    const ctl = new AbortController();
    ctl.abort();
    const got: unknown[] = [];
    for await (const e of mkStream(s).events.stream(undefined, { signal: ctl.signal })) got.push(e);
    expect(got).toEqual([]);
  });

  it("the thread stream resumes after a drop but stops at [DONE] without reconnecting", async () => {
    const s = sseFetch({ chunks: ['id: 1\ndata: {"n":1}\n\n'], drop: true }, { chunks: ['id: 2\ndata: {"n":2}\n\ndata: [DONE]\n\n'] });
    const got: unknown[] = [];
    for await (const e of mkStream(s).threads.stream({ path: { id: "t" } })) got.push(e);
    expect(got).toEqual([{ n: 1 }, { n: 2 }]);
    expect(s.sent).toHaveLength(2);
    expect(s.sent[1]!.headers["Last-Event-ID"]).toBe("1");
  });
});

describe("stream cleanup", () => {
  it("a consumer that stops early cancels the body reader and aborts the request", async () => {
    let cancelled = 0;
    let signal: AbortSignal | undefined;
    const f = (async (_u: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      const frame = `id: b:1\ndata: ${JSON.stringify({ type: "work.changed", id: 1, at: "t", itemId: "i", event: "e" })}\n\n`;
      const body = {
        getReader: () => ({
          read: async () => ({ done: false, value: new TextEncoder().encode(frame) }),
          cancel: async () => {
            cancelled++;
          },
        }),
      };
      return { ok: true, status: 200, headers: { get: () => null }, body } as unknown as Response;
    }) as unknown as typeof fetch;
    for await (const _ of mkStream({ fetch: f }).events.stream()) break;
    expect(cancelled).toBe(1);
    expect(signal?.aborted).toBe(true);
  });
});

describe("attachments.bytes", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  it("returns the served bytes as a Blob with the content type, sending auth to the thread's attachment route", async () => {
    const sent: { url: string; headers: Record<string, string> }[] = [];
    const f = (async (u: unknown, init?: RequestInit) => {
      sent.push({ url: String(u), headers: init?.headers as Record<string, string> });
      return { ok: true, status: 200, headers: { get: () => null }, blob: async () => new Blob([png], { type: "image/png" }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const blob = await createV1Client({ baseUrl: "http://hub/", token: "tok", fetch: f }).attachments.bytes({ path: { id: "t1", attachmentId: "a1" } });
    expect(sent[0]!.url).toBe("http://hub/v1/threads/t1/attachments/a1");
    expect(sent[0]!.headers.Authorization).toBe("Bearer tok");
    expect(blob.type).toBe("image/png");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(png);
  });
  it("maps a 404 to a V1ClientError not_found", async () => {
    const s = stub(404, { error: { code: "not_found", message: "gone" } });
    await expect(make(s).attachments.bytes({ path: { id: "t1", attachmentId: "zz" } })).rejects.toMatchObject({ code: "not_found", status: 404 });
  });
});

describe("attachments.uploadToThread", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  it("posts the raw bytes with the mime and the encoded name header, and returns the parsed attachment", async () => {
    const sent: { url: string; method?: string; headers: Record<string, string>; body: unknown }[] = [];
    const f = (async (u: unknown, init?: RequestInit) => {
      sent.push({ url: String(u), method: init?.method, headers: init?.headers as Record<string, string>, body: init?.body });
      return {
        ok: true,
        status: 201,
        headers: { get: () => null },
        json: async () => ({ id: "a1", name: "my pic.png", mimeType: "image/png", size: 4 }),
      } as unknown as Response;
    }) as unknown as typeof fetch;
    const out = await createV1Client({ baseUrl: "http://hub/", token: "tok", fetch: f }).attachments.uploadToThread({
      path: { id: "t1" },
      body: png,
      name: "my pic.png",
      mime: "image/png",
    });
    expect(out).toEqual({ id: "a1", name: "my pic.png", mimeType: "image/png", size: 4 });
    expect(sent[0]!.url).toBe("http://hub/v1/threads/t1/attachments");
    expect(sent[0]!.method).toBe("POST");
    expect(sent[0]!.body).toBe(png);
    expect(sent[0]!.headers["Content-Type"]).toBe("image/png");
    expect(sent[0]!.headers[ATTACHMENT_NAME_HEADER]).toBe("my%20pic.png");
    expect(sent[0]!.headers.Authorization).toBe("Bearer tok");
  });
  it("maps a 400 to a V1ClientError", async () => {
    const s = stub(400, { error: { code: "invalid_request", message: "too big" } });
    await expect(make(s).attachments.uploadToThread({ path: { id: "t1" }, body: png, name: "x.png", mime: "image/png" })).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("cross-wolf thread list (decision 0106)", () => {
  it("returns the wolves the hub could not ask as `unavailable`, decoded from the percent-encoded header", async () => {
    const list = [
      { wolf: "ranger", presence: "offline" },
      { wolf: "x", presence: "online", error: "line1\nnaïve" },
    ];
    const s = stub(200, { items: [], next: null }, { "x-wolfpack-unavailable": encodeURIComponent(JSON.stringify(list)) });
    expect(await make(s).threads.list({})).toEqual({ items: [], next: null, unavailable: list });
    expect(await make(stub(200, { items: [], next: null })).threads.list({})).toEqual({ items: [], next: null });
  });
});

describe("workspaces.branches", () => {
  it("sends GET /v1/workspaces/:id/branches through the real request path", async () => {
    const s = stub(200, { workspace: "acme", home: "wolf/alpha", branches: [] });
    expect(await make(s).workspaces.branches({ path: { id: "acme" } })).toEqual({ workspace: "acme", home: "wolf/alpha", branches: [] });
    expect(s.sent[0]).toMatchObject({ method: "GET", url: "http://hub/v1/workspaces/acme/branches" });
  });
});

describe("machine command timeout (ported from machine-command.test.ts)", () => {
  afterEach(() => vi.useRealTimers());
  const hangs =
    (answerAfter?: number): typeof fetch =>
    (_url, init) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        if (answerAfter !== undefined)
          setTimeout(
            () =>
              resolve(
                new Response(JSON.stringify({ id: "c-9", ok: false, code: "timeout" }), { status: 504, headers: { "Content-Type": "application/json" } }),
              ),
            answerAfter,
          );
      });
  it("waits 30 s for the hub, past the usual 20 s request timeout, so the hub's own 504 can arrive; a hub that never answers is a timeout error", async () => {
    vi.useFakeTimers();
    const body = { kind: "wolves.restart" as const };
    const pending = createV1Client({ baseUrl: "http://hub.test", fetch: hangs(25_000) }).machines.command({ path: { id: "box" }, body });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await pending).toMatchObject({ ok: false, code: "timeout" });
    const stuck = createV1Client({ baseUrl: "http://hub.test", fetch: hangs() })
      .machines.command({ path: { id: "box" }, body })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await stuck).toMatchObject({ code: "timeout" });
  });
});
