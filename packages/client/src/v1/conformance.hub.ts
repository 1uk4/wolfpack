/**
 * A small in-process fake hub for the conformance suite: a stateful `fetch` that answers the handful of routes the suite uses with
 * the shapes today's hub sends (legacy shapes where the transition shim maps them, v1 shapes for `direct` routes). Test support only.
 */
import { V1_ERROR_STATUS, type V1ErrorCode } from "@wolfpack/protocol";
import type { EventConn, Harness } from "./conformance.suite.js";
import { createV1Client } from "./client.js";

interface Stored { status: number; body: unknown }
const reply = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  ({ ok: status < 300, status, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null }, json: async () => body }) as unknown as Response;

export function createFakeHubHarness(): Harness & { sent: { method: string; path: string; headers: Record<string, string> }[] } {
  const sent: { method: string; path: string; headers: Record<string, string> }[] = [];
  const work = new Map<string, { item: Record<string, unknown>; rev: number }>();
  const threads: Record<string, unknown>[] = [];
  const replay = new Map<string, Stored>();
  const failures: { code: V1ErrorCode; retryAfter?: number }[] = [];
  let conns: EventConn[] = [];
  let opened = 0;
  const cursors: (string | undefined)[] = [];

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
    if (fail) return reply(V1_ERROR_STATUS[fail.code], { error: { code: fail.code, message: `scripted ${fail.code}` } }, fail.retryAfter !== undefined ? { "retry-after": String(fail.retryAfter) } : {});
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;

    if (method === "GET" && path === "/v1/wolves") return reply(200, { wolves: [{ name: "hal" }, { name: "lu" }] });

    if (method === "POST" && path === "/v1/work") {
      const key = headers["Idempotency-Key"]!;
      const seen = replay.get(key);
      if (seen) return reply(seen.status, seen.body);
      const id = `w${work.size + 1}`;
      const entry = { item: { id, title: body.title, kind: body.kind, stage: "todo", domain: body.domain, assignee: body.assignee }, rev: 1 };
      work.set(id, entry);
      const stored = { status: 201, body: { id, item: view(entry) } };
      replay.set(key, stored);
      return reply(stored.status, stored.body);
    }
    if (method === "GET" && path === "/v1/work") {
      return reply(200, { items: [...work.values()].filter((e) => e.item.domain === url.searchParams.get("domain")).map((e) => ({ ...e.item, dependsOn: [] })) });
    }
    const one = /^\/v1\/work\/([^/]+)$/.exec(path);
    if (method === "PATCH" && one) {
      const entry = work.get(one[1]!);
      if (!entry) return err("not_found", "no such item");
      const ifMatch = headers["If-Match"];
      if (ifMatch !== undefined && ifMatch !== `"${entry.rev}"`) return err("precondition_failed", "stale etag", { etag: `"${entry.rev}"` });
      Object.assign(entry.item, body);
      entry.rev++;
      return reply(200, { item: view(entry) });
    }

    if (method === "POST" && path === "/v1/wolves/hal/threads") {
      const t = { id: `t${threads.length + 1}`, wolf: "hal", kind: body.kind, title: `Feature ${body.workItemId}`, boundWorkItem: body.workItemId };
      threads.push(t);
      return reply(201, t);
    }
    if (method === "GET" && path === "/v1/wolves/hal/threads") return reply(200, { threads });
    const th = /^\/v1\/threads\/([^/]+)$/.exec(path);
    if (method === "GET" && th) {
      const t = threads.find((x) => x.id === th[1]);
      return t ? reply(200, { ...t, messages: [], busy: false, lastEventId: 0 }) : err("not_found", "no such thread");
    }

    if (method === "GET" && path === "/v1/events") {
      cursors.push(headers["Last-Event-ID"]);
      const c = conns[opened++] ?? { frames: [] };
      const queue = c.frames.map((f) => `id: ${f.id}\n${f.event ? `data: ${JSON.stringify(f.event)}\n` : ""}\n`);
      const stream = {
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
      return { ok: true, status: 200, headers: { get: () => null }, body: stream } as unknown as Response;
    }
    return err("not_found", `fake hub has no ${method} ${path}`);
  }) as unknown as typeof fetch;

  return {
    sent,
    client: createV1Client({ baseUrl: "http://hub", token: "tok", fetch: fetchFn, streamRetryBaseMs: 1 }),
    cursors: false,
    failNext: (f) => { failures.push(f); },
    hubCalls: () => sent.length,
    scriptEvents: (c) => { conns = c; opened = 0; cursors.length = 0; },
    resumeCursors: () => cursors,
  };
}
