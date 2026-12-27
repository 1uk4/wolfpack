/**
 * The wolfd router: modules register RouteDefs keyed by a V1_ROUTES row; the router owns the framing every request gets
 * (protocol-version header, /healthz, 404, 405, the client's version check) and the HttpError to v1 envelope mapping.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ATTACHMENT_MAX_BYTES,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  createV1RouteMatcher,
  v1ErrorEnvelopeOf,
  type V1HttpMethod,
} from "@wolfpack/protocol";
import { hub } from "../adapters/hub.js";
import { HttpError } from "../http-error.js";
import type { WolfdContext } from "../wolfd-context.js";

/** `METHOD /path`, a row of V1_ROUTES. */
type V1RouteKey = `${V1HttpMethod} ${string}`;

export interface RouteCtx {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  url: URL;
  /** The JSON body, `undefined` when it does not parse. */
  body(): Promise<unknown>;
  json(status: number, body: unknown): void;
  svc: WolfdContext;
}

export interface RouteDef {
  key: V1RouteKey;
  /** The route's `:name` param must be this wolf (404 otherwise), checked before the handler. */
  wolfScoped?: boolean;
  handler(c: RouteCtx): void | Promise<void>;
}

export interface RouterOptions {
  defs: readonly RouteDef[];
  svc: WolfdContext;
  checkWolf(name: string): void;
  /** The /healthz body (no auth, in-memory only). */
  health(): unknown;
  /** Is the server listening on a unix socket (read per request: it listens after the router is built). */
  unixSocket?(): boolean;
  /** Maps errors that are not HttpErrors (the memory package's cursor error) to an HttpError. */
  mapError?(e: unknown): HttpError | undefined;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

/** The client's `x-wolfpack-protocol-version`: absent is fine; garbage is invalid_request; another version is version_mismatch. */
function checkProtocolVersion(req: IncomingMessage): void {
  const v = req.headers[PROTOCOL_VERSION_HEADER.toLowerCase()];
  if (typeof v !== "string") return;
  if (!/^\d+$/.test(v.trim())) throw new HttpError("invalid_request", `bad ${PROTOCOL_VERSION_HEADER}`);
  if (Number(v) !== PROTOCOL_VERSION) throw new HttpError("version_mismatch", `server speaks protocol ${PROTOCOL_VERSION}, client sent ${v}`);
}

const DRAIN_MAX_BYTES = 4 * ATTACHMENT_MAX_BYTES;

/** Discard what is left of a refused request body so the client finishes writing and reads our error; destroy past a bound. */
function drainBounded(req: IncomingMessage, already = 0): void {
  let n = already;
  req.on("data", (c: Buffer) => {
    n += c.length;
    if (n > DRAIN_MAX_BYTES) req.destroy();
  });
  req.on("error", () => {});
  req.resume();
}

function sendError(res: ServerResponse, e: HttpError, req?: IncomingMessage): void {
  if (e.drain !== undefined && req) drainBounded(req, e.drain);
  const { status, body } = v1ErrorEnvelopeOf(e.code, e.message, randomUUID(), e.details);
  res.writeHead(status, {
    "Content-Type": "application/json",
    [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
    ...(e.details?.retryAfterSeconds ? { "Retry-After": String(e.details.retryAfterSeconds) } : {}),
  });
  res.end(JSON.stringify(body));
}

export class Router {
  private readonly byKey = new Map<string, RouteDef>();
  private readonly match: ReturnType<typeof createV1RouteMatcher<string>>;

  constructor(private readonly o: RouterOptions) {
    for (const d of o.defs) {
      if (this.byKey.has(d.key)) throw new Error(`duplicate route def ${d.key}`);
      this.byKey.set(d.key, d);
    }
    this.match = createV1RouteMatcher<string>(Object.fromEntries(o.defs.map((d) => [d.key, d.key])));
  }

  /** Serve one request; every error leaves as a v1 envelope (or just ends the response once headers went out). */
  serve(req: IncomingMessage, res: ServerResponse): void {
    this.dispatch(req, res).catch((e) => {
      if (res.headersSent) return void res.end();
      sendError(
        res,
        e instanceof HttpError ? e : (this.o.mapError?.(e) ?? new HttpError("engine_error", e instanceof Error ? e.message : "unexpected error")),
        req,
      );
    });
  }

  private async dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://wolfd");
    res.setHeader(PROTOCOL_VERSION_HEADER, String(PROTOCOL_VERSION));
    // Before any route, /healthz and streams included.
    const refusal = hub().localRequestRefusal(req, { unixSocket: this.o.unixSocket?.() });
    if (refusal) throw new HttpError("forbidden", refusal);
    if (url.pathname === "/healthz" && req.method === "GET") return sendJson(res, 200, this.o.health());
    const m = this.match(req.method ?? "GET", url.pathname);
    if (typeof m !== "object") {
      if (m === undefined) throw new HttpError("not_found", `no route ${url.pathname}`);
      throw new HttpError("invalid_request", `method ${req.method} not allowed`);
    }
    checkProtocolVersion(req);
    const def = this.byKey.get(m.entry)!;
    if (def.wolfScoped) this.o.checkWolf(m.params.name);
    if (def.key.includes(" /v1/threads/:id")) await this.o.svc.threads.restoreLoop(m.params.id);
    await def.handler({ req, res, params: m.params, url, body: () => readJson(req), json: (status, body) => sendJson(res, status, body), svc: this.o.svc });
  }
}
