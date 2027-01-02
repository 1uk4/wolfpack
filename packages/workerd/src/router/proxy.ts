import { request as httpRequest, createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { postStartRejectionCount } from "@wolfpack/engine/crash-guard";
import {
  ERROR_HTTP_STATUS,
  PROTOCOL_VERSION,
  v1ErrorEnvelope,
  v1ErrorEnvelopeOf,
  PROTOCOL_VERSION_HEADER,
  V1_ROUTE_KEYS,
  createV1RouteMatcher,
  type ErrorCode,
  type WolfSummary,
} from "@wolfpack/protocol";
import { baseHealth, createLagMonitor, localRequestRefusal, stampedVersion, type LagMonitor } from "@wolfpack/client/node";
import type { WolfRegistry } from "../adapters/registry.js";
import { getJson, socketOf } from "../adapters/socket.js";
import { DIRECT_TOKEN_HEADER, directTokenMatches } from "./direct-token.js";
import { verifySignedToken } from "@wolfpack/client/node";
import { DEVICE_WRITE_ROUTES, OWNER_WRITE_ROUTES, signedScopeAllows, wolfScopeOf, type CachedSigningKey } from "./signed-auth.js";
import { readKbDirect, type KbDirectOptions } from "@wolfpack/kb-read";
import { parseTokenScope, type TokenClaims } from "@wolfpack/protocol";

export interface WorkerdServerOptions {
  registry: WolfRegistry;
  /** Extra JSON for GET /healthz (children + restart counts). */
  health?: () => unknown;
  /** The install-bundle version this process runs from, shown as `bundle` in /healthz (the update watchdog checks it). */
  bundle?: () => string | null;
  /** Timeout for the per-wolf /v1/wolves probe during aggregation. Default 1000. */
  probeTimeoutMs?: number;
  /**
   * The local direct-console token (direct-token.ts). When set, /direct/v1/* serves the same /v1 API to a console on THIS machine while
   * the hub is unreachable: loopback callers only (403 forbidden otherwise, whatever interface workerd listens on), and only with the
   * token in X-Wolfpack-Direct-Token (401 unauthorized otherwise). A request carrying proxy headers (X-Forwarded-For, X-Forwarded-Host,
   * Forwarded, Via) is 403 too: something (tailscale serve/funnel, a reverse proxy) is relaying it onto loopback. Unset: /direct is 404.
   * The hub relay never reaches it (relay.ts refuses /direct paths).
   */
  directToken?: () => string;
  /**
   * Offline signed-token auth on /direct/v1 (signed-auth.ts): `Authorization: Bearer wpt1...` verified with the cached hub public key
   * (`key()`), valid until the token's own exp, no hub call. `machine` is this machine's id (a machine-scoped token must name it).
   * Works with or without `directToken`; the local direct token still passes (additive). `now` is for tests.
   */
  signedAuth?: { key: () => CachedSigningKey | undefined; machine?: string; now?: () => number };
  /** Read-only KB mirror routes on /direct/v1 (kb-direct.ts), for the domains `localDomains()` names only. Unset: kb paths are 404. */
  kbRead?: KbDirectOptions;
  /** Where refused signed tokens are logged (the caller only ever sees a flat 401). Default: silent. */
  log?: (m: string) => void;
  /** Called after a wolf's settings save (PUT /v1/wolves/:name/settings) came back 2xx, so workerd can re-read wolf.yaml and re-announce the wolf. */
  onWolfSettingsSaved?: (wolf: string) => void;
  /** Is this request from this machine? Default: the socket's peer address is loopback (isLoopbackPeer). */
  isLoopback?: (req: IncomingMessage) => boolean;
}

/** Release version: the VERSION beside the bundle (workerd.mjs, ./VERSION) or the package root (`pnpm runtime:update` stamp), else <package.json>-dev. */
/** Every V1 route, named by its own `METHOD /path` key: the proxy answers GET /v1/wolves itself and forwards the rest to the wolf they name. */
const matchAnyV1Route = createV1RouteMatcher(Object.fromEntries(V1_ROUTE_KEYS.map((k) => [k, k])));

export const VERSION = stampedVersion(
  [new URL("./VERSION", import.meta.url), new URL("../../VERSION", import.meta.url)],
  new URL("../../package.json", import.meta.url),
  { component: "workerd" },
);

/** wolfd's routes that put a hub-delivered message into a thread: wolf messages and send keys. */
const MESSAGE_RELEASE_ROUTES = new Set(["POST /v1/wolves/:name/messages/inbound", "POST /v1/wolves/:name/messages/decided", "POST /v1/wolves/:name/send"]);

/** Whether a card route's call id names a hand-off row (wolfd's `handoff-<workId>-<ms>`), however it is encoded. */
function isHandoffCard(callId: string | undefined): boolean {
  if (callId === undefined) return false;
  try {
    return decodeURIComponent(callId).startsWith("handoff-");
  } catch {
    return false; // wolfd cannot decode it either
  }
}

/** A loopback peer address (IPv4, IPv6 and IPv4-mapped IPv6). */
export const isLoopbackPeer = (a: string | undefined): boolean => !!a && (a === "::1" || /^(::ffff:)?127\./.test(a));

/** Headers a proxy adds: their presence means the loopback peer is a relay for someone else. */
const PROXY_HEADERS = ["x-forwarded-for", "x-forwarded-host", "forwarded", "via"];

/**
 * The /healthz body is unauthenticated, so it carries names, states and counts only: per-wolf socket `url` and `logFile` paths
 * and per-domain kb `lastError` text (which can quote filesystem paths) are dropped. No field here ever held a token.
 */
function publicHealth(extra: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...extra };
  if (Array.isArray(out.wolves))
    out.wolves = out.wolves.map((w) => (w && typeof w === "object" ? (({ url: _u, logFile: _l, ...rest }) => rest)(w as Record<string, unknown>) : w));
  if (out.kb && typeof out.kb === "object") {
    out.kb = Object.fromEntries(
      Object.entries(out.kb as Record<string, unknown>).map(([d, s]) => [
        d,
        s && typeof s === "object" ? (({ lastError: _e, ...rest }) => rest)(s as Record<string, unknown>) : s,
      ]),
    );
  }
  return out;
}

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host"]);

function sendError(res: ServerResponse, code: ErrorCode, message: string, _retryable = false, status = ERROR_HTTP_STATUS[code]): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const v1 = v1ErrorEnvelopeOf(code, message, randomUUID());
  const body = JSON.stringify(v1.body);
  res.writeHead(status === 405 ? 405 : v1.status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function forwardHeaders(h: IncomingHttpHeaders): IncomingHttpHeaders {
  const out: IncomingHttpHeaders = {};
  for (const [k, v] of Object.entries(h)) if (!HOP_BY_HOP.has(k.toLowerCase())) out[k] = v;
  return out;
}

/** Which wolf a /v1 request belongs to: the name in `wolves/:name/*`, or the prefix of the thread id `<wolf>/<rest>`. */
/** A thread create body is small (a brief at most); a bigger one is refused rather than buffered. */
const CREATE_BODY_MAX = 1024 * 1024;

/** The whole request body, or undefined past `max` bytes. */
async function readCapped(req: IncomingMessage, max: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > max) return undefined;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

/** The `wolf` a JSON body names, if any. */
function bodyWolf(body: Buffer): string | undefined {
  try {
    const w = (JSON.parse(body.toString("utf8")) as { wolf?: unknown } | null)?.wolf;
    return typeof w === "string" && w !== "" ? w : undefined;
  } catch {
    return undefined;
  }
}

export function wolfForRoute(params: Record<string, string>, query?: URLSearchParams): string | undefined {
  if (params.name !== undefined) return params.name;
  const q = query?.get("wolf");
  if (q) return q;
  if (params.id !== undefined) {
    const i = params.id.indexOf("/");
    return i > 0 ? params.id.slice(0, i) : undefined;
  }
  return undefined;
}

/** workerd's HTTP face: /v1 reverse proxy (plain forward, SSE streamed unbuffered) + /healthz. */
export class WorkerdServer {
  private readonly http: Server;
  private baseUrl = "";
  /** The configured listen host: a name this server is legitimately reached by. */
  private host: string | undefined;
  /** Started once listening succeeds (a failed start leaves nothing running); stopped in close(). */
  private lag: LagMonitor | undefined;

  constructor(private readonly opts: WorkerdServerOptions) {
    this.http = createServer((req, res) => {
      this.handle(req, res).catch((e) => sendError(res, "engine_error", e instanceof Error ? e.message : "unexpected error"));
    });
  }

  get url(): string {
    return this.baseUrl;
  }

  async listen(port = 0, host = "127.0.0.1"): Promise<string> {
    await new Promise<void>((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(port, host, () => resolve());
    });
    this.host = host;
    this.lag ??= createLagMonitor();
    this.baseUrl = `http://${host}:${(this.http.address() as AddressInfo).port}`;
    return this.baseUrl;
  }

  close(): Promise<void> {
    this.lag?.stop();
    this.http.closeAllConnections();
    return new Promise((resolve) => this.http.close(() => resolve()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://workerd");
    const method = req.method ?? "GET";
    // Before any route, /healthz and streams included. The local address covers a wildcard bind.
    const refusal = localRequestRefusal(req, { names: [this.host, req.socket.localAddress] });
    if (refusal) return sendError(res, "forbidden", refusal);
    if (url.pathname === "/healthz" && method === "GET") {
      // Deliberately unauthenticated and deliberately rich: the pack-health wolves light (work-wolfpack-LUQ7C2B) needs per-wolf state.
      // workerd listens on loopback or the tailnet only, and publicHealth() keeps it to names, states and restart counts (no secrets, no paths).
      const extra = this.opts.health?.();
      const body = JSON.stringify({
        ...baseHealth("workerd", (this.lag ??= createLagMonitor()), VERSION),
        postStartRejections: postStartRejectionCount(),
        ...(this.opts.bundle?.() ? { bundle: this.opts.bundle() } : {}),
        ...(extra && typeof extra === "object" ? publicHealth(extra as Record<string, unknown>) : {}),
      }); // base fields first: an existing `ok`/`wolves` body keeps winning
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
      return;
    }
    let signedClaims: TokenClaims | undefined;
    if (url.pathname.startsWith("/direct/v1/") && (this.opts.directToken || this.opts.signedAuth)) {
      const loopback = this.opts.isLoopback ?? ((r: IncomingMessage) => isLoopbackPeer(r.socket.remoteAddress));
      if (!loopback(req)) return sendError(res, "forbidden", "the direct console path is loopback only");
      if (PROXY_HEADERS.some((h) => req.headers[h] !== undefined))
        return sendError(res, "forbidden", "the direct console path does not accept proxied requests");
      let expected = "";
      try {
        expected = this.opts.directToken?.() ?? "";
      } catch {
        /* no token file: nothing matches */
      }
      const bearer = /^Bearer\s+(wpt1\.\S+)$/i.exec(String(req.headers.authorization ?? ""))?.[1];
      if (directTokenMatches(req.headers[DIRECT_TOKEN_HEADER], expected)) {
        delete req.headers[DIRECT_TOKEN_HEADER]; // never forwarded to the wolf
      } else if (bearer && this.opts.signedAuth) {
        const key = this.opts.signedAuth.key();
        const v = key ? verifySignedToken(key, bearer, this.opts.signedAuth.now?.()) : ({ ok: false, reason: "no cached key" } as const);
        if (!v.ok) {
          this.opts.log?.(`[workerd] direct path: signed token refused (${v.reason})`);
          return sendError(res, "unauthorized", "invalid token");
        }
        signedClaims = v.claims;
      } else return sendError(res, "unauthorized", "missing or wrong direct token");
      delete req.headers.authorization; // a hub credential, never forwarded to the wolf (both branches)
      url.pathname = url.pathname.slice("/direct".length);
      if (url.pathname === "/v1/kb" || url.pathname.startsWith("/v1/kb/")) {
        if (signedClaims && !signedScopeAllows(signedClaims, this.opts.signedAuth?.machine, undefined))
          return sendError(res, "forbidden", "token scope does not cover this machine");
        if (method === "OPTIONS") {
          res.writeHead(405, { allow: "GET", "content-type": "application/json" });
          res.end(JSON.stringify(v1ErrorEnvelope("invalid_request", "the offline KB mirror answers GET only", randomUUID()).body));
          return;
        }
        if (method !== "GET" && method !== "HEAD") return sendError(res, "forbidden", "the offline KB mirror is read-only");
        if (!this.opts.kbRead) return sendError(res, "not_found", `no such path: ${url.pathname}`);
        const r = readKbDirect(this.opts.kbRead, url.pathname, url.searchParams);
        if (r.status !== 200) return sendError(res, r.status === 400 ? "invalid_request" : r.status === 409 ? "conflict" : "not_found", r.message);
        const body = JSON.stringify(r.body);
        res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
        res.end(body);
        return;
      }
    }
    const path = url.pathname + url.search; // the normalised URL is the one source of truth for routing and forwarding
    if (!url.pathname.startsWith("/v1/")) return sendError(res, "not_found", `no such path: ${url.pathname}`);
    // /v1/wolves is answered here (never forwarded), so the version gate must live here too; forwarded routes also get wolfd's own check.
    const ver = req.headers[PROTOCOL_VERSION_HEADER.toLowerCase()];
    if (ver !== undefined) {
      if (!/^\d+$/.test(String(ver))) return sendError(res, "invalid_request", `${PROTOCOL_VERSION_HEADER} must be an integer`);
      if (Number(ver) !== PROTOCOL_VERSION) return sendError(res, "version_mismatch", `server speaks protocol ${PROTOCOL_VERSION}, client sent ${String(ver)}`);
    }
    const m = matchAnyV1Route(method, url.pathname);
    if (m === undefined) return sendError(res, "not_found", `no such path: ${url.pathname}`);
    if (m === "method") return sendError(res, "invalid_request", `method ${method} not allowed on ${url.pathname}`, false, 405);
    if (m.name.endsWith(" /v1/wolves/:name/drain")) return sendError(res, "forbidden", "a wolf is drained only from its own machine");
    // Scope first, before any route (including the aggregate list) answers: a token for another machine gets nothing.
    let only: string | undefined;
    if (signedClaims) {
      const s = parseTokenScope(signedClaims.scope);
      if ((s?.kind === "machine" || s?.kind === "wolf") && s.machine !== this.opts.signedAuth?.machine)
        return sendError(res, "forbidden", "token scope does not cover this machine");
      if (s?.kind === "device" && method !== "GET" && method !== "HEAD" && !DEVICE_WRITE_ROUTES.has(m.name))
        return sendError(res, "forbidden", "a device token cannot change wolf configuration");
      if (s?.kind !== "owner" && OWNER_WRITE_ROUTES.has(m.name)) return sendError(res, "forbidden", "only the owner can do this");
      // A hand-off is the owner's to decide: no wolf or machine credential may write to its card.
      if ((s?.kind === "machine" || s?.kind === "wolf") && method !== "GET" && method !== "HEAD" && isHandoffCard(m.params.callId))
        return sendError(res, "forbidden", "only the owner can answer a hand-off");
      // Only the hub delivers these, over its link: none of these credentials may fake one here.
      if ((s?.kind === "machine" || s?.kind === "wolf") && MESSAGE_RELEASE_ROUTES.has(m.name))
        return sendError(res, "forbidden", "only the hub delivers messages");
      only = wolfScopeOf(signedClaims);
    }
    if (m.name === "GET /v1/wolves") return this.listWolves(res, only);
    let body: Buffer | undefined;
    let wolf = wolfForRoute(m.params, url.searchParams);
    if (m.name === "POST /v1/threads") {
      // The v1 create names its wolf in the body (the query is the older form): read it to route, then forward the same bytes.
      body = await readCapped(req, CREATE_BODY_MAX);
      if (body === undefined) return sendError(res, "invalid_request", "body too large");
      wolf = bodyWolf(body) ?? wolf;
    }
    if (signedClaims && !signedScopeAllows(signedClaims, this.opts.signedAuth?.machine, wolf))
      return sendError(res, "forbidden", "token scope does not cover this wolf");
    if (!wolf || !this.opts.registry.has(wolf)) return sendError(res, "not_found", `unknown wolf: ${wolf ?? "(none)"}`);
    const upstream = this.opts.registry.upstream(wolf);
    if (!upstream) return sendError(res, "engine_error", `wolf ${wolf} is offline`, true);
    this.forward(req, res, upstream, wolf, path, m.name === "PUT /v1/wolves/:name/settings", body);
  }

  private forward(req: IncomingMessage, res: ServerResponse, upstream: string, wolf: string, path: string, settingsSave = false, body?: Buffer): void {
    const sock = socketOf(upstream);
    const target = new URL(path, sock ? "http://wolf" : upstream);
    const where = sock ? { socketPath: sock } : { hostname: target.hostname, port: target.port };
    const headers = forwardHeaders(req.headers);
    delete headers.origin; // vetted here; wolfd does not know the configured --host name
    const up = httpRequest({ ...where, path: target.pathname + target.search, method: req.method, headers }, (ur) => {
      if (settingsSave && (ur.statusCode ?? 0) >= 200 && (ur.statusCode ?? 0) < 300) {
        // The file is written before wolfd answers: announce once the whole 2xx answer has arrived and our response is done (finished, or the client left after a complete upstream answer).
        let announced = false;
        res.once("close", () => {
          if (announced || !ur.complete) return;
          announced = true;
          this.opts.onWolfSettingsSaved?.(wolf);
        });
      }
      res.writeHead(ur.statusCode ?? 502, forwardHeaders(ur.headers));
      res.flushHeaders();
      ur.pipe(res);
      ur.on("error", () => res.destroy());
    });
    up.on("error", (e) => sendError(res, "engine_error", `wolf ${wolf} unreachable: ${e.message}`, true));
    res.on("close", () => up.destroy());
    if (body) up.end(body);
    else req.pipe(up);
  }

  /**
   * Aggregate: one entry per supervised wolf. Online wolves are probed (their own /v1/wolves) so `busy` passes
   * through; if the probe fails the wolf is reported plain `online` (child healthy) — never busy-guessed.
   */
  private async listWolves(res: ServerResponse, only?: string): Promise<void> {
    const timeout = this.opts.probeTimeoutMs ?? 1000;
    const wolves = await Promise.all(
      this.opts.registry
        .wolves()
        .filter((w) => only === undefined || w.name === only)
        .map(async (w): Promise<WolfSummary> => {
          const base: WolfSummary = { id: w.id, name: w.name, host: w.host, status: "offline" };
          const upstream = this.opts.registry.upstream(w.name);
          if (!upstream) return base;
          try {
            const body = (await getJson(upstream, "/v1/wolves", timeout)) as { wolves?: WolfSummary[] };
            const own = body.wolves?.find((x) => x.name === w.name);
            if (own)
              return {
                ...base,
                host: own.host,
                status: own.status,
                ...(own.librarian !== undefined ? { librarian: own.librarian } : {}),
                ...(own.kbReadable !== undefined ? { kbReadable: own.kbReadable } : {}),
                ...(own.color !== undefined ? { color: own.color } : {}),
              };
          } catch {
            /* fall through */
          }
          return { ...base, status: "online" };
        }),
    );
    const body = JSON.stringify({ items: wolves.map((w) => ({ ...w, state: w.status })), next: null, wolves }); // the v1 page; `wolves` for older readers
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
  }
}
