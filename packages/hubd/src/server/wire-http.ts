/** The HTTP edge of the hub: request dispatch, the server with its upgrade handler, and listen (moved verbatim out of createHubServer). */
import { channel } from "node:diagnostics_channel";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { PROTOCOL_VERSION, PROTOCOL_VERSION_HEADER, CLIENT_HEADER, checkVersionGate, LINK_PATH, type Actor, type EventActor } from "@wolfpack/protocol";
import type { AsyncLocalStorage } from "node:async_hooks";
import { HubError, v1Error } from "./errors.js";
import { stallTracker } from "../services/activity/stall-tracker.js";
import { matchV1Route } from "./route-names.js";
import { isStaticPublicPath, requireRouteScope } from "../services/auth/scope-policy.js";
import type { AuthIdentity } from "../services/auth/auth.js";
import type { StaticHost } from "./static-host.js";
import type { HubHealth } from "../services/health/health.js";
import type { Link } from "../services/registry/link.js";
import type { createActivityDeriver } from "../services/activity/derive.js";
import { DEFAULT_SOCKET_MODE, listenOnSocket, type SocketIdentity } from "./socket.js";
import { LEGACY_REFUSED, LEGACY_TOKEN_MESSAGE, assertedActor, readActor } from "./actor.js";
import { send } from "./http.js";
import type { HubCtx } from "./context.js";
import type { createRouter } from "./router.js";
import type { HubOptions } from "../server.js";

export interface WireHttpDeps {
  /** Late: the health body exists once startup reaches it. */
  health: () => HubHealth | undefined;
  staticHost: StaticHost | undefined;
  authenticate: (req: IncomingMessage) => AuthIdentity | null;
  writerActor: AsyncLocalStorage<{ actor?: EventActor }>;
  wolfActorFor: (actor: Actor, named?: string) => { id: string };
  derive: ReturnType<typeof createActivityDeriver>;
  router: ReturnType<typeof createRouter<HubCtx>>;
  ctx: HubCtx;
  /** Late: the link is built before the first upgrade can arrive. */
  link: () => Link;
}

const requests = channel("wolfpack:hub.request");

export function createHubHttp(opts: HubOptions, d: WireHttpDeps): Server {
  const { staticHost, authenticate, writerActor, wolfActorFor, derive, router, ctx } = d;
  async function dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://hubd");
    res.setHeader(PROTOCOL_VERSION_HEADER, String(PROTOCOL_VERSION));
    if (url.pathname === "/healthz" && req.method === "GET") return send(res, 200, d.health()!.body()); // no auth, no KB/disk (health.ts)
    const m = matchV1Route(req.method ?? "GET", url.pathname);
    if (requests.hasSubscribers) requests.publish({ req, res, m });
    // Stall attribution: the route pattern only (never ids, query or auth), ended when the response closes.
    const endActivity = stallTracker.begin(`http:${req.method ?? "GET"} ${typeof m === "object" ? m.route.path : "(other)"}`);
    res.once("close", endActivity);
    // Static console at `/`: only a GET/HEAD no protocol route owns, never under /v1 (scope-policy.ts isStaticPublicPath). No token.
    if (staticHost && m === undefined && isStaticPublicPath(req.method ?? "GET", url.pathname) && staticHost.handle(req, res, url.pathname)) return;
    const isPublic = typeof m === "object" && m.route.public === true;
    let tokenId: string | undefined;
    let identity: AuthIdentity | undefined;
    if (!isPublic) {
      const id = authenticate(req); // 401 before 404/405/body reads
      if (!id && LEGACY_REFUSED.has(req)) throw new HubError("unauthenticated", LEGACY_TOKEN_MESSAGE, { reason: "repair_required" });
      if (!id) throw new HubError("unauthenticated", "missing or invalid bearer token");
      tokenId = id.tokenId;
      identity = id;
      const holder = writerActor.getStore();
      if (holder)
        holder.actor = {
          kind: id.scope.kind,
          id: id.scope.kind === "wolf" ? id.scope.wolf : id.scope.kind === "machine" ? id.scope.machine : (id.tokenId ?? id.owner),
        };
      let wolfId: string | undefined;
      if (id.kind === "worker") {
        // The wolf the TOKEN resolves to (X-Wolf is only a hint, validated against the host's active wolves); never the raw header.
        try {
          const named = req.headers["x-wolf"];
          const a = assertedActor(req);
          if (a) wolfId = wolfActorFor(a, (Array.isArray(named) ? named[0] : named)?.trim() || undefined).id;
        } catch {
          wolfId = undefined; // unresolved: no wolf attribution
        }
      }
      derive.setWorker(id.kind === "worker", wolfId);
    }
    if (m === undefined) throw new HubError("not_found", `no route ${url.pathname}`);
    if (m === "method") throw new HubError("invalid_request", `method ${req.method} not allowed`);
    const hdr = (n: string) => {
      const x = req.headers[n.toLowerCase()];
      return typeof x === "string" ? x.trim() : undefined;
    };
    // The client header is only judged when a floor is set: without one a malformed header must not start failing on switch day.
    const gate = checkVersionGate({
      protocolVersion: hdr(PROTOCOL_VERSION_HEADER),
      ...(opts.minClientVersion ? { client: hdr(CLIENT_HEADER), minClientVersion: opts.minClientVersion } : {}),
    });
    if (!gate.ok) throw new HubError(gate.code, gate.message, gate.details);
    if (identity) requireRouteScope(identity, m.name); // the one scope check (default deny); handlers keep their own finer checks
    const actor = readActor(req); // validated for every request; write routes call writeActor() and record the token identity on the ledger event
    const { params } = m;
    return router.handle(m.name, ctx, { req, res, url, params, identity, tokenId, m, actor });
  }

  const server = createServer((req, res) => {
    derive
      .run(req.headers, () => writerActor.run({}, () => dispatch(req, res)))
      .catch((e: unknown) => {
        if (!(e instanceof HubError)) console.error(`hubd: ${req.method} ${req.url} failed:`, e); // detail stays server-side
        const err = e instanceof HubError ? e : new HubError("engine_error", "internal hub error");
        if (!res.headersSent) {
          const a = v1Error(err.code, err.message, err.details);
          send(res, a.status, a.body);
        } else res.end();
      });
  });
  server.on("upgrade", (req, socket, head) => {
    if ((req.url ?? "").split("?")[0] === LINK_PATH) d.link().handleUpgrade(req, socket, head);
    else {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
    }
  });
  return server;
}

/** Listen on the unix socket or the TCP port; resolves the socket identity (socket mode) or the bound port (TCP). */
export async function listenHub(server: Server, opts: HubOptions, host: string): Promise<{ socketId?: SocketIdentity; port?: number }> {
  let socketId: SocketIdentity | undefined;
  await new Promise<void>((resolve, reject) => {
    if (opts.socketPath !== undefined)
      listenOnSocket(server, opts.socketPath, opts.socketMode ?? DEFAULT_SOCKET_MODE).then((id) => ((socketId = id), resolve()), reject);
    else {
      server.once("error", reject);
      server.listen(opts.port ?? 0, host, () => resolve());
    }
  });
  return { socketId, ...(opts.socketPath === undefined ? { port: (server.address() as AddressInfo).port } : {}) };
}
