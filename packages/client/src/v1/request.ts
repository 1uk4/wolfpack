import { findV1Route, type V1Route } from "@wolfpack/protocol";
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
}

export interface CallArgs extends LegacyArgs { signal?: AbortSignal; /** Stream resume point, sent as `Last-Event-ID`. */ lastEventId?: string }

/** Headers a write adds, decided from the call actually sent. F2-6 seam: Idempotency-Key and If-Match land here. */
export function writeHeaders(_route: V1Route, call: { body?: unknown }): Record<string, string> {
  return call.body !== undefined ? { "Content-Type": "application/json" } : {};
}

function check(schema: { safeParse(x: unknown): { success: boolean; error?: { message: string } } } | undefined, value: unknown, what: string): void {
  if (!schema) return;
  const r = schema.safeParse(value);
  if (!r.success) throw new V1ClientError("invalid_local", `${what} does not match the route schema: ${r.error?.message ?? ""}`.slice(0, 500));
}

/** The v1 request core: one function per request, driven by the V1_ROUTES entry, with the transition shim in between. */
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
    if ("invalid" in target) throw new V1ClientError("invalid_local", target.invalid);
    if ("unavailable" in target) {
      const why = target.why ? ` (${target.why})` : "";
      throw new V1ClientError("unavailable", `${method} ${path} is not served by today's hub; it lands with ${target.unavailable}${why}`, { owner: target.unavailable, route: `${method} ${path}` });
    }
    return { route, target: target as Extract<Outcome, { call: LegacyCall } | { multi: unknown }>, args: withBody };
  }

  /** Send one legacy call; a failure becomes a typed error. Returns the live response. */
  private async fetchLegacy(route: V1Route, call: LegacyCall, args: CallArgs, stream: boolean): Promise<Response> {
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
        headers: buildHeaders(this.opts.token, this.clientId, { ...(stream ? { Accept: "text/event-stream" } : {}), ...(args.lastEventId !== undefined ? { "Last-Event-ID": args.lastEventId } : {}), ...writeHeaders(route, call) }),
        ...(call.body !== undefined ? { body: JSON.stringify(call.body) } : {}),
        signal: ctl.signal,
      });
    } catch (e) {
      if (timedOut) throw new V1ClientError("timeout", `${call.method} ${call.path} got no response within ${ms} ms`);
      throw e;
    } finally {
      if (handle) clearTimeout(handle);
      if (!stream) args.signal?.removeEventListener("abort", onAbort);
    }
    if (!res.ok) {
      let data: unknown;
      try { data = await res.json(); } catch { data = undefined; }
      const retryAfter = res.headers.get("retry-after");
      throw errorFromBody(res.status, normaliseError(res.status, data, res.headers.get("x-request-id"), retryAfter ? { "retry-after": retryAfter } : {}));
    }
    return res;
  }

  private async json(res: Response): Promise<unknown> {
    try { return await res.json(); } catch { throw new V1ClientError("bad_response", "response is not JSON", undefined, undefined, res.status); }
  }

  /** One JSON route: returns the response parsed with the route's schema. */
  async call(method: string, path: string, args0: CallArgs = {}): Promise<unknown> {
    const { route, target, args } = this.plan(method, path, args0);
    let shaped: unknown;
    let status = 200;
    if ("multi" in target) {
      shaped = await target.multi(async (c) => {
        const res = await this.fetchLegacy(route, c, args, false);
        const data = await this.json(res);
        return c.response ? c.response(data, args) : data;
      });
    } else {
      const res = await this.fetchLegacy(route, target.call, args, false);
      status = res.status;
      const data = await this.json(res);
      shaped = target.call.response ? target.call.response(data, args) : data;
    }
    const parsed = route.response?.safeParse(fixList(shaped));
    if (!parsed?.success) throw new V1ClientError("bad_response", `response does not match the ${method} ${path} schema: ${parsed?.error.message ?? "no schema"}`.slice(0, 500), undefined, undefined, status);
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
          if (f.id !== undefined) lastId = f.id;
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
    const res = await this.fetchLegacy(route, target.call, args, true);
    if (!res.body) return;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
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
        if (data.length) yield { ...(id !== undefined ? { id } : {}), data: data.join("\n") };
      }
    }
  }
}
