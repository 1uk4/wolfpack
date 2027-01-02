import { V1_BY_KEY, WORK_BODY_LIMIT, parseBody, readJson, send, sendRevalidated } from "../http.js";
import { LINK_RELAY_MAX_BODY, THREAD_COLOR_KEYS, findV1Route, wolfForRoute } from "@wolfpack/protocol";
import { EventEmitter } from "node:events";
import { type ServerResponse } from "node:http";
import { HubError } from "../errors.js";
import { envelope } from "../../services/relay/errors.js";
import { OWNER_DEVICE_RELAY_ROUTES } from "../../services/auth/scope-policy.js";
import type { Handler } from "../router.js";

export const RELAY_ROUTE_NAMES = ["listWolves"] as const;
type Name = (typeof RELAY_ROUTE_NAMES)[number];

/** Strict request bodies of the paged-ask write routes (unknown fields are refused by the hub before it relays). */
const ASK_WRITE_BODIES: Record<
  string,
  { safeParse(v: unknown): { success: true; data: unknown } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }
> = {
  // The v1 route table's own body schemas: strict at the top and, for submit, in its nested `note`.
  saveCardPage: findV1Route("PUT", "/v1/threads/:id/cards/:callId/pages/:page/draft")!.body!,
  submitCard: findV1Route("POST", "/v1/threads/:id/cards/:callId/submit")!.body!,
  putCardNote: findV1Route("PUT", "/v1/threads/:id/cards/:callId/note")!.body!,
  bindCardText: findV1Route("POST", "/v1/threads/:id/cards/:callId/questions/:qid/text")!.body!,
};

/** A stand-in for ServerResponse that holds the relay's answer so it can be dropped (a 404 from a wolf without the checkout) or replayed. */
class BufferedRes extends EventEmitter {
  status = 0;
  headers: Record<string, unknown> = {};
  chunks: Buffer[] = [];
  headersSent = false;
  writableLength = 0;
  writableFinished = false;
  shouldKeepAlive = false;
  socket = undefined;
  finished: Promise<void>;
  private done!: () => void;
  constructor() {
    super();
    this.finished = new Promise((r) => {
      this.done = r;
    });
  }
  writeHead(status: number, headers?: Record<string, unknown>) {
    this.status = status;
    this.headers = { ...headers };
    this.headersSent = true;
    return this;
  }
  flushHeaders() {}
  setHeader(k: string, v: unknown) {
    this.headers[k] = v;
  }
  write(c: string | Buffer) {
    const chunk = Buffer.from(c);
    this.chunks.push(chunk);
    this.writableLength += chunk.length;
    return true;
  }
  end(c?: string | Buffer) {
    if (c) this.chunks.push(Buffer.from(c));
    this.writableFinished = true;
    this.emit("finish");
    this.done();
    return this;
  }
  destroy() {
    this.emit("close");
    this.done();
    return this;
  }
  replay(res: ServerResponse) {
    if (!this.writableFinished) return envelope(res, 502, "engine_error", "the machine did not finish its answer", true);
    res.writeHead(this.status || 502, this.headers as never);
    res.end(Buffer.concat(this.chunks));
  }
}

/** The router fallback: every wolf-scoped route is tunnelled to the wolf's host over its link, or answered from the hub's own data where noted. */
const relayFallback: Handler = async (ctx, { req, res, url, params, identity, m }) => {
  const { opts, relay, hostOf, packRoutes, registry, link } = ctx;
  // Only the hub's own delivery command may hand a wolf a message or a decision: relayed for no token, the owner's included.
  if (m.name === "wolfMessageInbound" || m.name === "wolfMessageDecided") throw new HubError("forbidden", "wolf messages are delivered by the hub only");
  if (m.name === "wolfSendInbound") throw new HubError("forbidden", "sent messages are delivered by the hub only");
  // Wolf-scoped routes (threads, memory, KB, graduation, ...) belong to the wolf hosts: tunnelled over the host's link (relay.ts).
  // A worker token must not reach into any host's wolves; console/browser tokens may.
  if (OWNER_DEVICE_RELAY_ROUTES.has(m.name)) ctx.gates.ownerCaller(identity); // before the wolf lookup and the body
  let wolf = wolfForRoute(params, url.searchParams);
  let hostedWolfQuery: string | undefined;
  let branchCandidates: string[] | undefined;
  if (!wolf && m.name === "getWorkspaceBranches") {
    // The branch tree is read on the wolf that hosts the workspace's checkout: the first subscribed wolf whose host is online.
    const ws = params.id!;
    const subscribed = (registry.list("wolves") as { name: string; domains?: string[] }[]).filter(
      (w) => w.domains?.includes(ws) && !registry.isRetired(w.name),
    );
    if (!subscribed.length) throw new HubError("not_found", `no wolf hosts workspace ${JSON.stringify(ws).slice(0, 60)}`);
    // Several wolves may subscribe to the workspace but only one has its checkout (the others answer 404 "not served"): try the online ones in order.
    // None online: route to the first anyway, so the relay answers its usual 503 machine_offline.
    const online = subscribed.filter((w) => {
      const h = hostOf(w.name);
      return h !== undefined && link.presence(h) === "online";
    });
    branchCandidates = (online.length ? online : [subscribed[0]!]).map((w) => w.name);
    wolf = branchCandidates[0];
    hostedWolfQuery = wolf;
  }
  const isThread = m.route.path.startsWith("/v1/threads");
  const createsThread = m.name === "createThread";
  if (!wolf && !createsThread && !(isThread && m.name === "listThreads")) throw new HubError("not_found", `no wolf in ${url.pathname}`);
  if (identity && identity.kind === "worker") throw new HubError("forbidden", "a worker token cannot use the console relay");
  let relayPath = url.pathname + url.search; // the routed URL, never raw req.url
  // The branch tree path names no wolf; the machine's workerd routes by the `wolf` query, so name the hosting wolf there.
  if (hostedWolfQuery) relayPath += `${url.search ? "&" : "?"}wolf=${encodeURIComponent(hostedWolfQuery)}`;
  // The v1 memory reads are served at their v1 path; the wolf host still answers them at the older path.
  if (m.name === "hubMemoryStatus" || m.name === "hubMemoryTopics")
    relayPath = `/v1/wolves/${encodeURIComponent(params.name!)}/memory${m.name === "hubMemoryTopics" ? "/session-topics" : ""}${url.search}`;
  // A JSON write is checked against its v1 body schema BEFORE it is relayed, so a bad body is 400 whether or not the machine is up. The body is read here and handed to the relay.
  let pre: Buffer | undefined;
  const v1 = V1_BY_KEY.get(`${m.route.method} ${m.route.path}`);
  if (v1?.body && m.route.method !== "GET") {
    // Read with the relay's own cap (a submit with base64 images is far above the work-write cap's spirit but within the relay's), not a second limit.
    const raw = await readJson(req, { maxBytes: LINK_RELAY_MAX_BODY, timeoutMs: opts.bodyTimeoutMs ?? 10_000 });
    parseBody(v1.body as never, raw);
    let forward = raw;
    if (createsThread) {
      // POST /v1/threads names its wolf in the body; the machine takes it as the `wolf` query.
      const { wolf: named, ...rest } = raw as { wolf: string };
      wolf = named;
      forward = rest;
      relayPath += `${url.search ? "&" : "?"}wolf=${encodeURIComponent(named)}`;
    }
    pre = Buffer.from(JSON.stringify(forward));
  }
  if (m.name === "listThreads" || m.name === "listChildren") {
    const buf = new BufferedRes();
    res.once("close", () => void (buf.writableFinished || buf.destroy()));
    const out = buf as unknown as ServerResponse;
    if (wolf) await relay.handleThread(req, out, wolf, relayPath);
    else await relay.listThreads(out, url.searchParams);
    await buf.finished;
    if (res.destroyed) return;
    return buf.status === 200 && buf.writableFinished ? sendRevalidated(req, res, buf.headers, Buffer.concat(buf.chunks)) : buf.replay(res);
  }
  if (!wolf) throw new HubError("not_found", `no wolf in ${url.pathname}`);
  if (isThread) {
    // The paged-ask writes are checked here, before the machine hears of them: an unknown field is 400, never forwarded.
    const askSchema = ASK_WRITE_BODIES[m.name];
    if (askSchema) {
      const raw = (pre ? JSON.parse(pre.toString("utf8")) : await readJson(req, { maxBytes: WORK_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 })) ?? {};
      parseBody(askSchema, raw);
      return relay.handleThread(req, res, wolf, relayPath, { body: Buffer.from(JSON.stringify(raw)) });
    }
    return relay.handleThread(req, res, wolf, relayPath, { stream: m.name === "streamThread", ...(pre ? { body: pre } : {}) });
  }
  if (branchCandidates && branchCandidates.length > 1) {
    // Buffer each answer (a branch tree is small); a 404 means "not this wolf's workspace", so move on, and replay the first other answer, or the last 404.
    let last: BufferedRes | undefined;
    for (const name of branchCandidates) {
      const buf = new BufferedRes();
      await relay.handle(req, buf as unknown as ServerResponse, name, relayPath.replace(/wolf=[^&]*$/, `wolf=${encodeURIComponent(name)}`), pre);
      await buf.finished;
      last = buf;
      if (buf.status !== 404) break;
    }
    return last!.replay(res);
  }
  if (m.name === "getMemorySettings" || m.name === "patchMemorySettings") {
    // wolfd has no pack.yaml: overlay the pack's budget for this wolf on its 200 view. Mode `none` (the default) reads as no budget.
    const buf = new BufferedRes();
    await relay.handle(req, buf as unknown as ServerResponse, wolf, relayPath, pre);
    await buf.finished;
    if (buf.status !== 200 || !buf.writableFinished) return buf.replay(res);
    let view: Record<string, unknown>;
    try {
      view = JSON.parse(Buffer.concat(buf.chunks).toString("utf8")) as Record<string, unknown>;
    } catch {
      return buf.replay(res);
    }
    let budget: unknown = null;
    try {
      const b = ((await packRoutes.getWolf(wolf)).body.wolf as { budget?: { mode?: string } } | undefined)?.budget;
      if (b && b.mode !== "none") budget = b;
    } catch {
      return buf.replay(res);
    } // a wolf not in the pack: the view as wolfd sent it
    const etag = Object.entries(buf.headers).find(([k]) => k.toLowerCase() === "etag")?.[1];
    if (typeof etag === "string") res.setHeader("ETag", etag); // the PATCH's If-Match comes from it
    return send(res, 200, { ...view, budget: { value: budget, source: "pack" } });
  }
  return relay.handle(req, res, wolf, relayPath, pre); // the routed URL, never raw req.url
};

export function createRelayFallback(): Handler {
  return relayFallback;
}

export function createHubRelayRoutes(): Record<Name, Handler> {
  return {
    listWolves: async (ctx, { res, identity }) => {
      const { liveState, registry } = ctx;
      // The pack's wolf list from the registry: online when the owning host's link is online (asleep/offline hosts show offline; the relay names the state).
      // A worker token sees only its own host's wolves (it must not enumerate other hosts).
      const wolves = (registry.wolvesView() as { name: string; host?: string; status?: string }[])
        .filter((w) => w.status !== "retired" && (!identity || identity.kind !== "worker" || w.host === identity.hostId))
        .map((w) => {
          const online = liveState.wolfState(w.host, w.name) === "online";
          const f: { librarian: boolean; kbReadable: boolean; color?: string } = online ? registry.kbFlags(w.name) : { librarian: false, kbReadable: false }; // flags only from a live link: an offline host claims nothing
          return {
            id: w.name,
            name: w.name,
            host: w.host ?? "",
            status: online ? "online" : "offline",
            librarian: f.librarian,
            kbReadable: f.kbReadable,
            ...(f.color && (THREAD_COLOR_KEYS as readonly string[]).includes(f.color) ? { color: f.color } : {}),
          }; // an unknown key is dropped: the client schema is an enum and one bad value would fail the whole roster
        });
      // v1 `items`: the same wolves as pack-backed rows (pack fields + state) carrying the legacy fields. `wolves` stays for the console and harness until F17.
      const pack = await registry.readPack();
      const items = wolves.map((w) => {
        const { status: _s, ...pw } = (pack?.wolves[w.name] ?? {}) as Record<string, unknown>;
        // The registry host wins over the pack machine until F17, when `wolves`/`host` go.
        return { ...pw, ...w, ...(w.host ? { machine: w.host } : {}), state: w.status };
      });
      return send(res, 200, { items, next: null, wolves });
    },
  };
}
