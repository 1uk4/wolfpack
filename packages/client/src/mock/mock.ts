/**
 * In-memory mock of the v1 client (work-wolfpack-EUO9eJS). Its type IS `V1Api` (derived from ops.ts), and the handlers below are typed
 * against `V1Api` too, so a change to a route's args or result breaks the real client and this mock together. One conformance suite
 * (conformance.suite.ts) runs against both.
 *
 * Behaviour it copies from the real client: request validation against the route schemas (`invalid_local`), typed errors from the SAME
 * `errorFromBody`, Idempotency-Key replay on POST, If-Match checks, and event-stream resume with Last-Event-ID.
 * Routes with no handler here throw `unavailable` with owner "mock"; add a handler when a test needs one.
 */
import { EventsQuerySchema, V1_ERROR_STATUS, findV1Route, matchesEventFilter, type V1ErrorCode } from "@wolfpack/protocol";
import { withNearest, type V1Api } from "../routes/client.js";
import { V1ClientError, errorFromBody } from "../transport/errors.js";
import { ops, type Op } from "../routes/ops.js";
import { check, type CallArgs } from "../transport/request.js";

/** What the hub does server-side for GET /v1/events: the types and workspace filters; `resync` always passes; the pack map frame only with `activity=1`. */
function eventFilter(ev: unknown, a: { query?: Record<string, unknown> }): unknown {
  const e = (ev && typeof ev === "object" ? ev : {}) as Record<string, unknown>;
  if (e.type === "resync") return ev;
  if (e.type === "pack.activity") return a.query?.activity === "1" ? ev : undefined;
  const q = EventsQuerySchema.safeParse(a.query ?? {});
  if (!q.success) return ev;
  const workspace = typeof e.workspace === "string" ? e.workspace : typeof e.domain === "string" ? e.domain : undefined;
  return matchesEventFilter(q.data, { type: String(e.type), ...(workspace !== undefined ? { workspace } : {}) }) ? ev : undefined;
}

export interface MockEventFrame {
  id: string;
  event?: Record<string, unknown>;
}
export interface MockEventConn {
  frames: MockEventFrame[];
  drop?: boolean;
}

/** Levers a test pulls on the mock; not part of the v1 interface. */
export interface MockControl {
  /** The next call that passes validation fails with this error (status from the v1 table; `retryAfter` in seconds). */
  failNext(f: { code: V1ErrorCode; retryAfter?: number }): void;
  /** Calls that got past validation and the unavailable check, the mock's equivalent of requests reaching the hub. */
  calls(): number;
  /** The n-th `events.stream` connection plays the n-th script; a connection with `drop` is cut after its frames and the stream reconnects. */
  scriptEvents(conns: MockEventConn[]): void;
  /** The Last-Event-ID each event connection opened with. */
  resumeCursors(): (string | undefined)[];
}
export type MockV1Client = V1Api & { readonly mock: MockControl };

type Impl = { [NS in keyof V1Api]?: Partial<V1Api[NS]> };
interface Entry {
  item: Record<string, unknown>;
  rev: number;
}

export function createMockV1Client(): MockV1Client {
  const work = new Map<string, Entry>();
  const threads: Record<string, unknown>[] = [];
  const wolves = ["ranger", "lu"];
  const replay = new Map<string, unknown>();
  const failures: { code: V1ErrorCode; retryAfter?: number }[] = [];
  let conns: MockEventConn[] = [];
  let opened = 0;
  let calls = 0;
  let keys = 0;
  const cursors: (string | undefined)[] = [];

  const view = (e: Entry) => ({ ...e.item, etag: `"${e.rev}"` });
  const fail = (code: V1ErrorCode, message: string, details?: Record<string, unknown>, headers?: Record<string, string>) =>
    errorFromBody(V1_ERROR_STATUS[code], { code, message, ...(details ? { details } : {}), ...(headers ? { headers } : {}) });
  /** The requested page of `all`: `limit` items from the position the cursor names. */
  const paged = <T>(all: T[], q: { limit?: number; cursor?: string } | undefined) => {
    const start = q?.cursor ? Number(q.cursor) : 0;
    const end = start + (q?.limit ?? 100);
    return { items: all.slice(start, end), next: end < all.length ? String(end) : null };
  };

  const impl: Impl = {
    wolves: {
      list: async (args) =>
        paged(
          wolves.map((w) => ({ id: w, name: w, state: "online", status: "online" })),
          args?.query,
        ),
    },
    work: {
      create: async ({ body }) => {
        if (Array.isArray(body)) throw new V1ClientError("invalid_local", "work.create takes one item against today's hub (no array form)");
        const id = `w${work.size + 1}`;
        const entry: Entry = {
          item: { id, title: body.title, kind: body.kind, stage: body.stage ?? "todo", domain: body.domain, assignee: body.assignee },
          rev: 1,
        };
        work.set(id, entry);
        return { item: view(entry) as never };
      },
      list: async (args) => {
        const q = args?.query ?? {};
        const all = [...work.values()]
          .map((e) => e.item)
          .filter((i) => i.domain === q.workspace && (q.stage === undefined || i.stage === q.stage) && (q.assignee === undefined || i.assignee === q.assignee));
        return paged(all.map((i) => ({ ...i, dependsOn: [] })) as never[], q);
      },
      update: async ({ path, body }, extra) => {
        const entry = work.get(path.id);
        if (!entry) throw fail("not_found", "no such item");
        if (extra?.ifMatch !== undefined && extra.ifMatch !== `"${entry.rev}"`) throw fail("precondition_failed", "stale etag", { etag: `"${entry.rev}"` });
        Object.assign(entry.item, body);
        entry.rev++;
        return { item: view(entry) as never };
      },
    },
    threads: {
      create: async ({ body }) => {
        const b = body as { kind: "home" | "feature"; wolf: string; workItemId?: string };
        const t = { id: `t${threads.length + 1}`, wolf: b.wolf, kind: b.kind, title: `Feature ${b.workItemId}`, boundWorkItem: b.workItemId };
        threads.push(t);
        return t as never;
      },
      list: async (args) => paged(threads.filter((t) => !args?.query?.wolf || t.wolf === args.query.wolf) as never[], args?.query),
      get: async ({ path }) => {
        const t = threads.find((x) => x.id === path.id);
        if (!t) throw fail("not_found", "no such thread");
        return { ...t, messages: [], busy: false, lastEventId: 0 } as never;
      },
      /** The mock has no ledger: every thread has zero usage. */
      cost: async ({ path }) => {
        if (!threads.some((x) => x.id === path.id)) throw fail("not_found", "no such thread");
        return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, usd: null, partial: false };
      },
      costSplit: async ({ path }) => {
        if (!threads.some((x) => x.id === path.id)) throw fail("not_found", "no such thread");
        const zero = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 0, otherUsd: 0, unpriced: 0 };
        const today = new Date().toISOString().slice(0, 10);
        return { total: zero, own: zero, helperCount: 0, byAgent: [], byTask: [], today, byDay: [], topHelpers: [], partial: false };
      },
      /** The mock has no git: every thread is without a worktree. */
      git: async ({ path }) => {
        if (!threads.some((x) => x.id === path.id)) throw fail("not_found", "no such thread");
        return { worktree: null };
      },
    },
    events: {
      stream: async function* (args, extra) {
        const a = (args ?? {}) as { query?: Record<string, unknown> };
        const call = (extra ?? {}) as CallArgs;
        let last = call.lastEventId;
        for (;;) {
          const conn = conns[opened++];
          if (!conn || call.signal?.aborted) return;
          cursors.push(last);
          for (const f of conn.frames) {
            last = f.id;
            if (!f.event) continue;
            const out = eventFilter(f.event, { query: a.query });
            if (out !== undefined) yield out as never;
            if (call.signal?.aborted) return;
          }
          if (!conn.drop) return;
        }
      },
    },
  };

  const api: Record<string, Record<string, unknown>> = {};
  for (const [ns, group] of Object.entries(ops)) {
    api[ns] = {};
    for (const [name, o] of Object.entries(group as Record<string, Op<unknown, unknown>>)) {
      const handler = (impl as Record<string, Record<string, ((a: unknown, e: unknown) => unknown) | undefined>>)[ns]?.[name];
      const run = (args: CallArgs): { handler: (a: unknown, e: unknown) => unknown } => {
        const route = findV1Route(o.method, o.path);
        if (!route) throw new Error(`no /v1 route ${o.method} ${o.path}`);
        const body = args.body !== undefined ? args.body : route.body?.safeParse({}).success ? {} : undefined;
        check(route.params, args.path ?? {}, "path params");
        check(route.query, args.query ?? {}, "query");
        if (route.body) check(route.body, body, "body");
        if (!handler)
          throw new V1ClientError("unavailable", `${o.method} ${o.path} has no handler in the mock client`, { owner: "mock", route: `${o.method} ${o.path}` });
        return { handler };
      };
      const isWrite = o.method === "POST" || (o.method === "PATCH" && o.path === "/v1/work");
      if (o.kind === "sse") {
        api[ns]![name] = (args?: CallArgs, extra?: CallArgs) => {
          const merged = { ...args, ...extra };
          return (async function* () {
            const { handler: h } = run(merged);
            calls++;
            const f = failures.shift();
            if (f) throw fail(f.code, `scripted ${f.code}`);
            yield* h(args, merged) as AsyncGenerator<unknown>;
          })();
        };
      } else {
        api[ns]![name] = async (args?: CallArgs, extra?: CallArgs) => {
          const merged = { ...args, ...extra };
          const { handler: h } = run(merged);
          calls++;
          const key = isWrite ? (merged.idempotencyKey ?? `mock-key-${++keys}`) : undefined;
          try {
            if (key !== undefined && replay.has(key)) return replay.get(key);
            const f = failures.shift();
            if (f) throw fail(f.code, `scripted ${f.code}`, undefined, f.retryAfter !== undefined ? { "retry-after": String(f.retryAfter) } : undefined);
            const out = await h(args, merged);
            if (key !== undefined) replay.set(key, out);
            return out;
          } catch (e) {
            if (key !== undefined && e instanceof V1ClientError && e.idempotencyKey === undefined) e.idempotencyKey = key;
            throw e;
          }
        };
      }
    }
  }
  const mock: MockControl = {
    failNext: (f) => {
      failures.push(f);
    },
    calls: () => calls,
    scriptEvents: (c) => {
      conns = c;
      opened = 0;
      cursors.length = 0;
    },
    resumeCursors: () => cursors,
  };
  return Object.assign(withNearest(api as never as { kb: { search(a: never): Promise<never> } }), { mock }) as unknown as MockV1Client;
}
