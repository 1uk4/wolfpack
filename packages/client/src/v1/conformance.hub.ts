/**
 * A small in-process fake hub for the conformance suite: a stateful `fetch` that answers the handful of routes the suite uses with
 * the shapes today's hub sends (legacy shapes where the transition shim maps them, v1 shapes for `direct` routes). Test support only.
 */
import { EventsQuerySchema, V1_ERROR_STATUS, findV1Route, matchesEventFilter, type V1ErrorCode } from "@wolfpack/protocol";
import type { EventConn, Harness } from "./conformance.suite.js";
import { createV1Client } from "./client.js";

interface Stored { status: number; body: unknown }
const reply = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  ({ ok: status < 300, status, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null }, json: async () => body }) as unknown as Response;

const FAKE_ROUTES = {
  listWolves: ["GET", "/v1/wolves"], hubCreateWork: ["POST", "/v1/work"], hubListWork: ["GET", "/v1/work"], hubPatchWork: ["PATCH", "/v1/work/:id"],
} as const;
/** A success reply, parsed with the V1_ROUTES response schema first: a fake that drifts from the real shape fails here. */
function legacy(name: keyof typeof FAKE_ROUTES, status: number, body: unknown): Response {
  const r = findV1Route(...FAKE_ROUTES[name])?.response;
  if (!r) throw new Error(`${name} is not a JSON route`);
  const parsed = r.safeParse(body);
  if (!parsed.success) throw new Error(`fake hub reply for ${name} does not match its route schema: ${parsed.error.message}`.slice(0, 600));
  return reply(status, body);
}
/** Thread replies keep today's legacy shapes: the transition shim reshapes them, so there is no V1 schema to check until F18-6 deletes the shim. */
const shimShape = (status: number, body: unknown): Response => reply(status, body);
/** Codes today's hub sends as a bare `{code, message}` body, not the v1 envelope. */
const LEGACY_BODY: V1ErrorCode[] = ["machine_offline", "not_found"];

export function createFakeHubHarness(): Harness & { sent: { method: string; path: string; headers: Record<string, string> }[]; openStreams(): number } {
  const sent: { method: string; path: string; headers: Record<string, string> }[] = [];
  const work = new Map<string, { item: Record<string, unknown>; rev: number }>();
  const threads: Record<string, unknown>[] = [];
  const replay = new Map<string, Stored>();
  const failures: { code: V1ErrorCode; retryAfter?: number }[] = [];
  let conns: EventConn[] = [];
  let opened = 0;
  const cursors: (string | undefined)[] = [];
  let open = 0;

  const view = (e: { item: Record<string, unknown>; rev: number }) => ({ ...e.item, etag: `"${e.rev}"` });
  const err = (code: V1ErrorCode, message: string, details?: Record<string, unknown>) =>
    reply(V1_ERROR_STATUS[code], { error: { code, message, ...(details ? { details } : {}) } });

  const fetchFn = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const path = url.pathname;
    sent.push({ method, path, headers });
    const fail = failures.shift();
    if (fail) return reply(V1_ERROR_STATUS[fail.code], LEGACY_BODY.includes(fail.code) ? { code: fail.code, message: `scripted ${fail.code}` } : { error: { code: fail.code, message: `scripted ${fail.code}` } }, fail.retryAfter !== undefined ? { "retry-after": String(fail.retryAfter) } : {});
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;

    if (method === "GET" && path === "/v1/wolves") { const rows = [{ id: "ranger", name: "ranger", host: "m1", state: "online", status: "online" }, { id: "lu", name: "lu", host: "m1", state: "online", status: "online" }]; return legacy("listWolves", 200, { items: rows, next: null, wolves: rows }); }

    if (method === "POST" && path === "/v1/work") {
      const key = headers["Idempotency-Key"]!;
      const seen = replay.get(key);
      if (seen) return legacy("hubCreateWork", seen.status, seen.body);
      const id = `w${work.size + 1}`;
      const entry = { item: { id, title: body.title, kind: body.kind, stage: "todo", domain: body.domain, assignee: body.assignee }, rev: 1 };
      work.set(id, entry);
      const stored = { status: 201, body: { id, item: view(entry) } };
      replay.set(key, stored);
      return legacy("hubCreateWork", stored.status, stored.body);
    }
    if (method === "GET" && path === "/v1/work") {
      // The hub pages by id: `cursor` is the last id of the previous page, `next` is null on the last page.
      const all = [...work.values()].filter((e) => e.item.domain === (url.searchParams.get("domain") ?? url.searchParams.get("workspace"))).map((e) => ({ ...e.item, dependsOn: [] })).sort((a, b) => (a.id < b.id ? -1 : 1));
      const cursor = url.searchParams.get("cursor");
      const rest = cursor === null ? all : all.filter((i) => i.id > cursor);
      const limit = url.searchParams.get("limit");
      const page = limit === null ? rest : rest.slice(0, Number(limit));
      return legacy("hubListWork", 200, { items: page, next: page.length < rest.length ? page[page.length - 1]!.id : null });
    }
    const one = /^\/v1\/work\/([^/]+)$/.exec(path);
    if (method === "PATCH" && one) {
      const entry = work.get(one[1]!);
      if (!entry) return err("not_found", "no such item");
      const ifMatch = headers["If-Match"];
      if (ifMatch !== undefined && ifMatch !== `"${entry.rev}"`) return err("precondition_failed", "stale etag", { etag: `"${entry.rev}"` });
      Object.assign(entry.item, body);
      entry.rev++;
      return legacy("hubPatchWork", 200, { item: view(entry) });
    }

    if (method === "POST" && path === "/v1/threads" && url.searchParams.get("wolf") === "ranger") {
      const t = { id: `t${threads.length + 1}`, wolf: "ranger", kind: body.kind, title: `Feature ${body.workItemId}`, boundWorkItem: body.workItemId };
      threads.push(t);
      return shimShape(201, t);
    }
    if (method === "GET" && path === "/v1/threads") {
      const wolf = url.searchParams.get("wolf");
      return shimShape(200, { items: threads.filter((t) => !wolf || t.wolf === wolf), next: null }); // the hub page; the wolves it could not ask ride in a header
    }
    const th = /^\/v1\/threads\/([^/]+)$/.exec(path);
    if (method === "GET" && th) {
      const t = threads.find((x) => x.id === th[1]);
      return t ? shimShape(200, { ...t, messages: [], busy: false, lastEventId: 0 }) : err("not_found", "no such thread");
    }

    if (method === "GET" && path === "/v1/events") {
      cursors.push(headers["Last-Event-ID"]);
      const c = conns[opened++] ?? { frames: [] };
      // The hub filters by `types` and `workspace` itself; `resync` always passes.
      const q = EventsQuerySchema.safeParse(Object.fromEntries(url.searchParams));
      const keep = (e: Record<string, unknown>) => e.type === "resync" || !q.success || matchesEventFilter(q.data, { type: String(e.type), ...(typeof e.workspace === "string" ? { workspace: e.workspace } : typeof e.domain === "string" ? { workspace: e.domain } : {}) });
      const queue = c.frames.map((f) => `id: ${f.id}\n${f.event && keep(f.event) ? `data: ${JSON.stringify(f.event)}\n` : ""}\n`);
      open++;
      let closed = false;
      const close = () => { if (!closed) { closed = true; open--; } };
      init?.signal?.addEventListener("abort", close, { once: true });
      const stream = {
        getReader: () => ({
          cancel: async () => { close(); },
          read: async () => {
            if (init?.signal?.aborted) throw new Error("aborted");
            const next = queue.shift();
            if (next !== undefined) return { done: false, value: new TextEncoder().encode(next) };
            if (c.drop) { close(); throw new Error("connection reset"); }
            close();
            return { done: true, value: undefined };
          },
        }),
      };
      return { ok: true, status: 200, headers: { get: () => null }, body: stream } as unknown as Response;
    }
    return err("not_found", `fake hub has no ${method} ${path}`);
  }) as unknown as typeof fetch;

  return {
    sent,
    client: createV1Client({ baseUrl: "http://hub", token: "tok", fetch: fetchFn, streamRetryBaseMs: 1 }),
    cursors: true,
    failNext: (f) => { failures.push(f); },
    hubCalls: () => sent.length,
    openStreams: () => open,
    scriptEvents: (c) => { conns = c; opened = 0; cursors.length = 0; },
    resumeCursors: () => cursors,
  };
}
