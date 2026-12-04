import { AttachmentSchema, findV1Route, type Attachment, type KbSearchBody, type KbSearchHit, type V1Route } from "@wolfpack/protocol";
import { buildHeaders, resolveClientId } from "../headers.js";
import { V1ClientError, errorFromBody } from "./errors.js";
import { fixList, normaliseError, resolve, type LegacyArgs, type LegacyCall, type Outcome } from "./transition.js";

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
  /** The offline fallback for `kb.nearest`: the mirror's lexical search (`mirrorSearch` of @wolfpack/kb/client). The SDK does not depend on the KB package. */
  mirror?: (req: KbSearchBody) => KbSearchHit[];
}

/**
 * Per-call options, the last argument of every method. `ifMatch`: the etag the caller loaded (sent as If-Match on a write; a stale one
 * is `PreconditionFailedError`). `idempotencyKey`: reuse the key of a failed attempt (`error.idempotencyKey`) to retry the same call.
 * The SDK never retries by itself; without a key each logical call gets a fresh one.
 */
export interface CallOptions {
  signal?: AbortSignal; ifMatch?: string; idempotencyKey?: string;
  /** Streams: resume point, sent as `Last-Event-ID`. */
  lastEventId?: string;
  /** Streams: called with the id of every frame as it arrives (keepalives included), so a caller that restarts the stream can resume. */
  onEventId?: (id: string) => void;
}
export interface CallArgs extends LegacyArgs, CallOptions {}

function newKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Headers a write adds, decided from the call actually sent: Content-Type for a body, Idempotency-Key on every legacy POST sent and on the
 * batch PATCH /v1/work (06 §1; a retry with the same key is safe), If-Match when the caller gave an etag on a non-GET.
 * A fan-out sends If-Match on its first write only, and never on a GET.
 * Batch PATCH ops keep their own per-op `if_match` in the body.
 */
export function writeHeaders(route: V1Route, call: { method: string; body?: unknown }, opts: { ifMatch?: string; idempotencyKey?: string } = {}): Record<string, string> {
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

/** Throws the typed error for a shim outcome that cannot be sent (invalid or unavailable); the mock uses it too so both agree. */
export function rejectOutcome(method: string, path: string, target: Outcome): void {
  if ("invalid" in target) throw new V1ClientError("invalid_local", target.invalid);
  if ("unavailable" in target) {
    const why = target.why ? ` (${target.why})` : "";
    throw new V1ClientError("unavailable", `${method} ${path} is not served by today's hub; it lands with ${target.unavailable}${why}`, { owner: target.unavailable, route: `${method} ${path}` });
  }
}

/** The v1 request core: one function per request, driven by the V1_ROUTES entry, with the transition shim in between. */
/** The X-Wolfpack-Unavailable header: percent-encoded JSON list of {wolf, presence, error?}. A header that does not decode is ignored, never an error. */
export function decodeUnavailable(h: string | null | undefined): unknown[] | undefined {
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

  /** Validate the v1 request against the route's schemas and resolve it through the shim. */
  private plan(method: string, path: string, args: CallArgs): { route: V1Route; target: Extract<Outcome, { call: LegacyCall } | { multi: unknown }>; args: CallArgs } {
    const route = findV1Route(method, path);
    if (!route) throw new Error(`no /v1 route ${method} ${path}`);
    // An optional body (abort, skip) is `{}` when the caller gave none.
    const body = args.body !== undefined ? args.body : route.body?.safeParse({}).success ? {} : undefined;
    check(route.params, args.path ?? {}, "path params");
    check(route.query, args.query ?? {}, "query");
    if (route.body) check(route.body, body, "body");
    const withBody: CallArgs = { ...args, ...(body !== undefined ? { body } : {}) };
    const target = resolve(route, withBody);
    rejectOutcome(method, path, target);
    return { route, target: target as Extract<Outcome, { call: LegacyCall } | { multi: unknown }>, args: withBody };
  }

  /** Send one legacy call; a failure becomes a typed error. Returns the live response. */
  private async fetchLegacy(route: V1Route, call: LegacyCall, args: CallArgs, stream: boolean, idem?: { key: string; n: number; ifMatchSent: boolean }, hook?: { close?: () => void }): Promise<Response> {
    // Several keyed legacy calls for one v1 call (multi) share the logical key, suffixed so their different bodies never collide.
    // Only calls that carry a key take a number; a GET or PUT in the fan-out does not.
    const keyed = call.method === "POST" || (call.method === "PATCH" && route.path === "/v1/work");
    const key = idem && keyed ? (idem.n++ === 0 ? idem.key : `${idem.key}-${idem.n - 1}`) : undefined;
    // If-Match goes on the first write only: later calls of a fan-out act on state the first one already changed.
    let ifMatch: string | undefined;
    if (args.ifMatch !== undefined && call.method !== "GET" && !idem?.ifMatchSent) { ifMatch = args.ifMatch; if (idem) idem.ifMatchSent = true; }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(call.query ?? {})) if (v !== undefined) qs.append(k, String(v));
    const q = qs.toString();
    const url = this.base + call.path + (q ? `?${q}` : "");
    // One controller: the caller's signal and (non-stream) our timeout both abort it. No AbortSignal.any (older browsers lack it).
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    if (args.signal?.aborted) ctl.abort();
    else args.signal?.addEventListener("abort", onAbort, { once: true });
    const ms = this.opts.requestTimeoutMs ?? 20_000;
    let timedOut = false;
    const handle = stream ? undefined : setTimeout(() => { timedOut = true; ctl.abort(); }, ms);
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: call.method,
        headers: buildHeaders(this.opts.token, this.clientId, { ...(stream ? { Accept: "text/event-stream" } : {}), ...(args.lastEventId !== undefined ? { "Last-Event-ID": args.lastEventId } : {}), ...writeHeaders(route, call, { ...(ifMatch !== undefined ? { ifMatch } : {}), ...(key !== undefined ? { idempotencyKey: key } : {}) }), ...call.raw?.headers }),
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
    const close = () => { args.signal?.removeEventListener("abort", onAbort); ctl.abort(); };
    if (hook) hook.close = close;
    if (!res.ok && !call.accept?.includes(res.status)) {
      if (stream) close();
      let data: unknown;
      try { data = await res.json(); } catch { data = undefined; }
      const retryAfter = res.headers.get("retry-after");
      throw this.keyed(errorFromBody(res.status, normaliseError(res.status, data, res.headers.get("x-request-id"), retryAfter ? { "retry-after": retryAfter } : {})), key);
    }
    return res;
  }

  private keyed(e: V1ClientError, key: string | undefined): V1ClientError {
    if (key !== undefined && e.idempotencyKey === undefined) e.idempotencyKey = key;
    return e;
  }

  private async json(res: Response): Promise<unknown> {
    try { return await res.json(); } catch { throw new V1ClientError("bad_response", "response is not JSON", undefined, undefined, res.status); }
  }

  /** One JSON route: returns the response parsed with the route's schema. */
  async call(method: string, path: string, args0: CallArgs = {}): Promise<unknown> {
    const { route, target, args } = this.plan(method, path, args0);
    let shaped: unknown;
    let status = 200;
    let unavailable: unknown[] | undefined;
    const idem = { key: args.idempotencyKey ?? newKey(), n: 0, ifMatchSent: false };
    if ("multi" in target) {
      shaped = await target.multi(async (c) => {
        const res = await this.fetchLegacy(route, c, args, false, idem);
        const data = await this.json(res);
        return c.response ? c.response(data, args) : data;
      });
    } else {
      const res = await this.fetchLegacy(route, target.call, args, false, idem);
      status = res.status;
      unavailable = decodeUnavailable(res.headers.get("x-wolfpack-unavailable"));
      const data = await this.json(res);
      shaped = target.call.response ? target.call.response(data, args) : data;
    }
    const parsed = route.response?.safeParse(fixList(shaped));
    if (!parsed?.success) throw new V1ClientError("bad_response", `response does not match the ${method} ${path} schema: ${parsed?.error.message ?? "no schema"}`.slice(0, 500), undefined, undefined, status);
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
    const res = await this.fetchLegacy(route, { method: "GET", path }, args, false);
    try { return await res.blob(); } catch { throw new V1ClientError("bad_response", "response body could not be read", undefined, undefined, res.status); }
  }

  /**
   * POST raw bytes to a thread's attachment route (the hub relays it to the wolf): same auth, timeout and typed errors as `call`; the
   * answer (the stored attachment) is validated against the protocol's `AttachmentSchema`.
   */
  async upload(path: string, data: Blob | Uint8Array, headers: Record<string, string>, args: CallOptions = {}): Promise<Attachment> {
    const route = { method: "POST", path } as V1Route;
    const res = await this.fetchLegacy(route, { method: "POST", path, raw: { body: data as BodyInit, headers } }, args, false);
    const parsed = AttachmentSchema.safeParse(await this.json(res));
    if (!parsed.success) throw new V1ClientError("bad_response", `response does not match the attachment schema: ${parsed.error.message}`.slice(0, 500), undefined, undefined, res.status);
    return parsed.data;
  }

  /**
   * One SSE route as parsed events that survive a dropped connection: remembers the last frame id and reconnects with `Last-Event-ID`
   * (backoff, at most 8 failed attempts in a row), applies the route's frame filter, stops at `[DONE]`, a clean close with nothing
   * received, or the caller's abort. A 4xx or any non-transient typed error is thrown. A `resync` event is yielded like any other.
   */
  async *stream(method: string, path: string, args0: CallArgs = {}): AsyncGenerator<unknown> {
    const { target, args } = this.plan(method, path, args0);
    const frame = "call" in target ? target.call.frame : undefined;
    const base = this.opts.streamRetryBaseMs ?? 500;
    let lastId = args0.lastEventId;
    let failures = 0;
    for (;;) {
      if (args.signal?.aborted) return;
      let got = 0;
      try {
        for await (const f of this.frames(method, path, { ...args0, ...(lastId !== undefined ? { lastEventId: lastId } : {}) })) {
          got++;
          failures = 0;
          if (f.id !== undefined) { lastId = f.id; args0.onEventId?.(f.id); }
          if (f.data === "[DONE]") return;
          let ev: unknown;
          try { ev = JSON.parse(f.data); } catch { continue; }
          const out = frame ? frame(ev, args) : ev;
          if (out !== undefined) yield out;
        }
        if (got === 0) return;
      } catch (e) {
        if (args.signal?.aborted) return;
        const transient = !(e instanceof V1ClientError) || (e.status ?? 0) >= 500 || e.code === "timeout" || e.code === "rate_limited";
        if (!transient || ++failures > 8) throw e;
      }
      if (args.signal?.aborted) return;
      await new Promise<void>((done) => {
        const t = setTimeout(done, Math.min(10_000, base * 2 ** Math.max(0, failures - 1)));
        args.signal?.addEventListener("abort", () => { clearTimeout(t); done(); }, { once: true });
      });
    }
  }

  /** One SSE route: the raw frames (`data` is the frame payload). */
  async *frames(method: string, path: string, args0: CallArgs = {}): AsyncGenerator<{ id?: string; data: string }> {
    const { route, target, args } = this.plan(method, path, args0);
    if (!("call" in target)) throw new Error(`${method} ${path} is not a single-call stream route`);
    const hook: { close?: () => void } = {};
    const res = await this.fetchLegacy(route, target.call, args, true, undefined, hook);
    if (!res.body) { hook.close?.(); return; }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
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
        if (data.length) yield { ...(id !== undefined ? { id } : {}), data: data.join("\n") };
        else if (id !== undefined) yield { id, data: "" };
      }
    }
    } finally {
      // A consumer that stops early (break, return, throw) must not leave the body open or the abort listener attached.
      try { await reader.cancel?.(); } catch { /* already closed */ }
      hook.close?.();
    }
  }
}
