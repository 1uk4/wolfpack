import { AttachmentSchema, findV1Route, type Attachment, type KbSearchBody, type KbSearchHit, type V1Route } from "@wolfpack/protocol";
import { buildHeaders, resolveClientId } from "./headers.js";
import { V1ClientError, errorFromBody, normaliseError } from "./errors.js";

export interface V1ClientOptions {
  /** The hub's origin (optionally with a path prefix). Every v1 route goes to the hub, which resolves the machine (design 06). */
  baseUrl: string;
  /** Bearer token. Without one no credentials are sent. */
  token?: string;
  /** Who is calling, `name/semver`; malformed throws at construction. */
  client?: string;
  fetch?: typeof fetch;
  /** Ms a non-stream request may wait for the response headers. Default 20000. */
  requestTimeoutMs?: number;
  /** First wait (ms) before a stream reconnects; doubles per failed attempt up to 10 s. Default 500. */
  streamRetryBaseMs?: number;
  /** Longest wait (ms) for a stream's headers, then for its next bytes (pings count); keep above server pings and the hub relay's 30 s head timeout. Default 70000; <= 0 is off. */
  streamSilenceMs?: number;
  /** The offline fallback for `kb.nearest`: the mirror's lexical search (`mirrorSearch` of @wolfpack/kb-read/client). The SDK does not depend on the KB package. */
  mirror?: (req: KbSearchBody) => KbSearchHit[];
  /**
   * Send requests without checking them against the route schemas first, so the server's own refusal comes back. Test rigs only; default false.
   * @internal
   */
  skipRequestValidation?: boolean;
}

/**
 * Per-call options, the last argument of every method. `ifMatch`: the etag the caller loaded (sent as If-Match on a write; a stale one
 * is `PreconditionFailedError`). `idempotencyKey`: reuse the key of a failed attempt (`error.idempotencyKey`) to retry the same call.
 * The SDK never retries by itself; without a key each logical call gets a fresh one.
 */
export interface CallOptions {
  signal?: AbortSignal;
  ifMatch?: string;
  idempotencyKey?: string;
  /** Streams: resume point, sent as `Last-Event-ID`. */
  lastEventId?: string;
  freshQuery?: () => Record<string, string | number | undefined>; // only stream() reads it: merged over `query`, read again before every connection attempt
  /** Sent as If-None-Match: a conditional GET (`frames.fileConditional`, where a 304 is the answer), or `*` to create (`wolves.putSkill`). */
  ifNoneMatch?: string;
  /** Streams: called with the id of every frame as it arrives (keepalives included), so a caller that restarts the stream can resume. */
  onEventId?: (id: string) => void;
  /** Streams: called for every comment block (`: ka`, `: connected`): the server is there, with nothing to say. */
  onComment?: () => void;
  /** Streams: called when a connection that answered ends, for whatever reason. */
  onDisconnect?: () => void;
  /** The presence watch routes: one lease per id, sent as `x-wolfpack-watch-id`. */
  watchId?: string;
}
export interface CallArgs extends CallOptions {
  path?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: unknown;
}

/** One HTTP request as sent. */
interface Call {
  method: string;
  path: string;
  query?: Record<string, unknown>;
  body?: unknown;
  /** A raw (non-JSON) request body with its own headers (an attachment upload); sent as is, instead of `body`. */
  raw?: { body: BodyInit; headers: Record<string, string> };
  /** Statuses besides 2xx whose body is the answer, not an error. */
  accept?: readonly number[];
}
/** Per-op extras of `V1Core.call`: statuses that answer (not fail) and a reshape of the parsed body before validation. */
export interface CallShape {
  accept?: readonly number[];
  shape?: (data: unknown) => unknown;
}

function fill(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:([A-Za-z]+)/g, (_, k: string) => {
    const v = params[k];
    if (v === undefined) throw new V1ClientError("invalid_local", `missing path param ${k} for ${path}`);
    return encodeURIComponent(v);
  });
}

/**
 * A GET list answered as a bare array or as `{items}` without `next` is one page: `next: null` is added, but only when the route's
 * response schema declares `next` (a strict `{items}` schema would reject the extra key). Anything else passes through.
 */
export function onePage(data: unknown, schema?: unknown): unknown {
  const declaresNext = (): boolean => {
    const shape = (schema as { shape?: Record<string, unknown> } | undefined)?.shape;
    return shape === undefined || "next" in shape;
  };
  if (Array.isArray(data)) return declaresNext() ? { items: data, next: null } : { items: data };
  if (data && typeof data === "object" && Array.isArray((data as { items?: unknown }).items) && !("next" in data) && declaresNext())
    return { ...(data as object), next: null };
  return data;
}

class StreamSilent extends Error {}
const limited = (ms: number) => ms > 0 && Number.isFinite(ms);

async function readWithin<T>(read: Promise<T>, ms: number): Promise<T> {
  if (!limited(ms)) return read;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silent = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StreamSilent(`stream received nothing for ${ms} ms`)), ms);
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    return await Promise.race([read, silent]);
  } finally {
    clearTimeout(timer);
  }
}

function newKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Headers a write adds, decided from the call actually sent: Content-Type for a body, Idempotency-Key on every POST and on the
 * batch PATCH /v1/work (06 §1; a retry with the same key is safe), If-Match when the caller gave an etag on a non-GET.
 * Batch PATCH ops keep their own per-op `if_match` in the body.
 */
function writeHeaders(
  route: V1Route,
  call: { method: string; body?: unknown },
  opts: { ifMatch?: string; idempotencyKey?: string } = {},
): Record<string, string> {
  const h: Record<string, string> = call.body !== undefined ? { "Content-Type": "application/json" } : {};
  if (call.method === "POST" || (call.method === "PATCH" && route.path === "/v1/work")) h["Idempotency-Key"] = opts.idempotencyKey ?? newKey();
  if (opts.ifMatch !== undefined && call.method !== "GET") h["If-Match"] = opts.ifMatch;
  return h;
}

export function check(schema: { safeParse(x: unknown): { success: boolean; error?: { message: string } } } | undefined, value: unknown, what: string): void {
  if (!schema) return;
  const r = schema.safeParse(value);
  if (!r.success) throw new V1ClientError("invalid_local", `${what} does not match the route schema: ${r.error?.message ?? ""}`.slice(0, 500));
}

/** The X-Wolfpack-Unavailable header: percent-encoded JSON list of {wolf, presence, error?}. A header that does not decode is ignored, never an error. */
function decodeUnavailable(h: string | null | undefined): unknown[] | undefined {
  if (!h) return undefined;
  try {
    const v = JSON.parse(decodeURIComponent(h));
    return Array.isArray(v) ? v.filter((e) => e && typeof e === "object" && typeof (e as { wolf?: unknown }).wolf === "string") : undefined;
  } catch {
    return undefined;
  }
}

export class V1Core {
  private readonly base: string;
  private readonly clientId: string;
  private readonly fetchFn: typeof fetch;
  constructor(private readonly opts: V1ClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, "");
    this.clientId = resolveClientId(opts.client);
    this.fetchFn = opts.fetch ?? ((...a) => fetch(...a));
  }

  private get silenceMs(): number {
    return this.opts.streamSilenceMs ?? 70_000;
  }

  /** Validate the v1 request against the route's schemas and build the request to send. */
  private plan(method: string, path: string, args: CallArgs): { route: V1Route; call: Call; args: CallArgs } {
    const route = findV1Route(method, path);
    if (!route) throw new Error(`no /v1 route ${method} ${path}`);
    // An optional body (abort, skip) is `{}` when the caller gave none.
    const body = args.body !== undefined ? args.body : route.body?.safeParse({}).success ? {} : undefined;
    if (!this.opts.skipRequestValidation) {
      check(route.params, args.path ?? {}, "path params");
      check(route.query, args.query ?? {}, "query");
      if (route.body) check(route.body, body, "body");
    }
    const withBody: CallArgs = { ...args, ...(body !== undefined ? { body } : {}) };
    const call: Call = {
      method: route.method,
      path: fill(route.path, args.path),
      ...(args.query !== undefined ? { query: args.query } : {}),
      ...(body !== undefined ? { body } : {}),
    };
    return { route, call, args: withBody };
  }

  /** Send one request; a failure becomes a typed error. Returns the live response. */
  private async send(route: V1Route, call: Call, args: CallArgs, stream: boolean, hook?: { close?: () => void }): Promise<Response> {
    const keyed = call.method === "POST" || (call.method === "PATCH" && route.path === "/v1/work");
    const key = keyed ? (args.idempotencyKey ?? newKey()) : undefined;
    const ifMatch = args.ifMatch !== undefined && call.method !== "GET" ? args.ifMatch : undefined;
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(call.query ?? {})) if (v !== undefined) qs.append(k, String(v));
    const q = qs.toString();
    const url = this.base + call.path + (q ? `?${q}` : "");
    // One controller: the caller's signal and (non-stream) our timeout both abort it. No AbortSignal.any (older browsers lack it).
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    if (args.signal?.aborted) ctl.abort();
    else args.signal?.addEventListener("abort", onAbort, { once: true });
    // A machine command waits 30 s: the hub's own 504 (past its 25 s wait for the machine) must be able to arrive before we give up.
    const ms = stream ? this.silenceMs : (this.opts.requestTimeoutMs ?? (call.path.endsWith("/commands") ? 30_000 : 20_000));
    let timedOut = false;
    const handle =
      stream && !limited(ms)
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            ctl.abort();
          }, ms);
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: call.method,
        headers: buildHeaders(this.opts.token, this.clientId, {
          ...(stream ? { Accept: "text/event-stream" } : {}),
          ...(args.lastEventId !== undefined ? { "Last-Event-ID": args.lastEventId } : {}),
          ...(args.ifNoneMatch !== undefined ? { "If-None-Match": args.ifNoneMatch } : {}),
          ...(args.watchId !== undefined ? { "x-wolfpack-watch-id": args.watchId } : {}),
          ...writeHeaders(route, call, { ...(ifMatch !== undefined ? { ifMatch } : {}), ...(key !== undefined ? { idempotencyKey: key } : {}) }),
          ...call.raw?.headers,
        }),
        ...(call.raw ? { body: call.raw.body } : call.body !== undefined ? { body: JSON.stringify(call.body) } : {}),
        signal: ctl.signal,
      });
    } catch (e) {
      if (stream) args.signal?.removeEventListener("abort", onAbort);
      if (timedOut) throw this.keyed(new V1ClientError("timeout", `${call.method} ${call.path} got no response within ${ms} ms`), key);
      throw e;
    } finally {
      if (handle) clearTimeout(handle);
      if (!stream) args.signal?.removeEventListener("abort", onAbort);
    }
    const close = () => {
      args.signal?.removeEventListener("abort", onAbort);
      ctl.abort();
    };
    if (hook) hook.close = close;
    if (!res.ok && !call.accept?.includes(res.status)) {
      let data: unknown;
      try {
        data = await res.json();
      } catch {
        data = undefined;
      }
      if (stream) close();
      const retryAfter = res.headers.get("retry-after");
      throw this.keyed(
        errorFromBody(res.status, normaliseError(res.status, data, res.headers.get("x-request-id"), retryAfter ? { "retry-after": retryAfter } : {})),
        key,
      );
    }
    return res;
  }

  private keyed(e: V1ClientError, key: string | undefined): V1ClientError {
    if (key !== undefined && e.idempotencyKey === undefined) e.idempotencyKey = key;
    return e;
  }

  private async json(res: Response): Promise<unknown> {
    if (res.status === 204) return undefined;
    try {
      return await res.json();
    } catch {
      throw new V1ClientError("bad_response", "response is not JSON", undefined, undefined, res.status);
    }
  }

  /** One JSON route: returns the response parsed with the route's schema. `extra` lets an op accept a non-2xx answer and reshape it. */
  async call(method: string, path: string, args0: CallArgs = {}, extra: CallShape = {}): Promise<unknown> {
    const { route, call, args } = this.plan(method, path, args0);
    const res = await this.send(route, { ...call, ...(extra.accept ? { accept: extra.accept } : {}) }, args, false);
    const status = res.status;
    const unavailable = decodeUnavailable(res.headers.get("x-wolfpack-unavailable"));
    const data = await this.json(res);
    const shaped = extra.shape ? extra.shape(data) : data;
    const parsed = route.response?.safeParse(method === "GET" ? onePage(shaped, route.response) : shaped); // only a GET answers a list; a create answering `{items}` is not a page
    if (!parsed?.success)
      throw new V1ClientError(
        "bad_response",
        `response does not match the ${method} ${path} schema: ${parsed?.error.message ?? "no schema"}`.slice(0, 500),
        undefined,
        undefined,
        status,
      );
    // A cross-wolf thread list names the wolves it could not ask in a header (decision 0106); the page result carries them as `unavailable`.
    if (unavailable?.length && path === "/v1/threads" && parsed.data && typeof parsed.data === "object") return { ...(parsed.data as object), unavailable };
    return parsed.data;
  }

  /**
   * GET a raw-bytes route (the thread's attachment bytes): same auth, base URL, timeout and typed errors as `call`, but the body is returned
   * as a Blob (typed by the response's Content-Type). Not a V1_ROUTES route: the hub relays it from the wolf's legacy bytes route.
   */
  async bytes(path: string, args: CallOptions = {}): Promise<Blob> {
    const route = { method: "GET", path } as V1Route;
    const res = await this.send(route, { method: "GET", path }, args, false);
    try {
      return await res.blob();
    } catch {
      throw new V1ClientError("bad_response", "response body could not be read", undefined, undefined, res.status);
    }
  }

  /** A GET answered with bytes plus the response's `ETag`; with `ifNoneMatch` a 304 is `notModified` (no bytes). */
  async bytesMeta(path: string, args: CallOptions = {}): Promise<{ blob: Blob; etag?: string; notModified: boolean }> {
    const route = { method: "GET", path } as V1Route;
    const res = await this.send(route, { method: "GET", path, accept: [304] }, args, false);
    const etag = res.headers.get("etag") ?? undefined;
    if (res.status === 304) return { blob: new Blob([]), ...(etag ? { etag } : {}), notModified: true };
    try {
      return { blob: await res.blob(), ...(etag ? { etag } : {}), notModified: false };
    } catch {
      throw new V1ClientError("bad_response", "response body could not be read", undefined, undefined, res.status);
    }
  }

  /**
   * POST raw bytes to a thread's attachment route (the hub relays it to the wolf): same auth, timeout and typed errors as `call`; the
   * answer (the stored attachment) is validated against the protocol's `AttachmentSchema`.
   */
  async upload(path: string, data: Blob | Uint8Array, headers: Record<string, string>, args: CallOptions = {}): Promise<Attachment> {
    const route = { method: "POST", path } as V1Route;
    const res = await this.send(route, { method: "POST", path, raw: { body: data as BodyInit, headers } }, args, false);
    const parsed = AttachmentSchema.safeParse(await this.json(res));
    if (!parsed.success)
      throw new V1ClientError(
        "bad_response",
        `response does not match the attachment schema: ${parsed.error.message}`.slice(0, 500),
        undefined,
        undefined,
        res.status,
      );
    return parsed.data;
  }

  /**
   * One SSE route as parsed events that survive a dropped connection: reconnects from the last frame id (backoff, at most 8 failures in a row),
   * stops at `[DONE]`, a clean close with nothing received, or abort. A 4xx or other non-transient error is thrown; `resync` is yielded.
   */
  async *stream(method: string, path: string, args0: CallArgs = {}): AsyncGenerator<unknown> {
    const { args } = this.plan(method, path, args0);
    const base = this.opts.streamRetryBaseMs ?? 500;
    let lastId = args0.lastEventId;
    let failures = 0;
    let silences = 0;
    for (;;) {
      if (args.signal?.aborted) return;
      let got = 0;
      try {
        const fresh = args0.freshQuery?.();
        const attempt = { ...args0, ...(fresh ? { query: { ...args0.query, ...fresh } } : {}), ...(lastId !== undefined ? { lastEventId: lastId } : {}) };
        for await (const f of this.frames(method, path, attempt, () => (silences = 0))) {
          got++;
          failures = 0;
          if (f.id !== undefined) {
            lastId = f.id;
            args0.onEventId?.(f.id);
          }
          if (f.data === "[DONE]") return;
          let ev: unknown;
          try {
            ev = JSON.parse(f.data);
          } catch {
            continue;
          }
          yield ev;
        }
        if (got === 0) return;
      } catch (e) {
        if (args.signal?.aborted) return;
        const transient = !(e instanceof V1ClientError) || (e.status ?? 0) >= 500 || e.code === "timeout" || e.code === "rate_limited";
        if (e instanceof StreamSilent) silences++;
        else if (!transient || ++failures > 8) throw e;
      }
      if (args.signal?.aborted) return;
      await new Promise<void>((done) => {
        const t = setTimeout(done, Math.min(10_000, base * 2 ** Math.max(0, failures + silences - 1)));
        args.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            done();
          },
          { once: true },
        );
      });
    }
  }

  /** One SSE route: the raw frames (`data` is the frame payload); throws when the stream goes silent. */
  async *frames(method: string, path: string, args0: CallArgs = {}, onBytes?: () => void): AsyncGenerator<{ id?: string; data: string }> {
    const { route, call, args } = this.plan(method, path, args0);
    const hook: { close?: () => void } = {};
    const res = await this.send(route, call, args, true, hook);
    if (!res.body) {
      hook.close?.();
      return;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await readWithin(reader.read(), this.silenceMs);
        if (done) break;
        onBytes?.();
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          let id: string | undefined;
          const data: string[] = [];
          for (const line of block.split("\n")) {
            if (line.startsWith("id:")) id = line.slice(3).trim();
            else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
          }
          // An id-only frame (no data) is a keepalive carrying the cursor: yielded as data "" so `stream` can advance past it.
          if (block.startsWith(":")) args0.onComment?.();
          if (data.length) yield { ...(id !== undefined ? { id } : {}), data: data.join("\n") };
          else if (id !== undefined) yield { id, data: "" };
        }
      }
    } finally {
      // Abort first and don't await the cancel: on a dead connection it may never settle.
      hook.close?.();
      reader.cancel?.()?.catch(() => {});
      args0.onDisconnect?.();
    }
  }
}
