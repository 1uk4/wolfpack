/**
 * Worker link: one WebSocket per host on GET /v1/link. Authenticates BEFORE upgrading (worker token with a hostId only; console/browser
 * tokens are refused), registers the host and its wolves from `hello`, tracks presence
 * (online / asleep / offline), and drops the link when its token is revoked. Relay frames from the worker (res/chunk/end/rerr) are
 * handed to `onRelayFrame` (relay.ts); `onDown` fires when a registered link closes, so in-flight relayed requests fail.
 *
 * Wolves are pre-registered by the operator: a hello/wolf.add can only attach a known, unretired wolf that is unowned or already on
 * this host. Anything else is `rejected` (welcome.rejected / an error frame) and logged; nothing is created.
 * Presence: an asleep host (sleep frame, or clean close of a laptop) stays asleep until it reconnects (heartbeat traffic does not
 * undo it) and turns offline after `asleepOfflineMs` (default 12h).
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import {
  LINK_CLOSE,
  LINK_DEAD_AFTER_MS,
  LINK_ASLEEP_OFFLINE_MS,
  LINK_HEARTBEAT_MS,
  LINK_HELLO_MAX_PAYLOAD,
  LINK_HELLO_TIMEOUT_MS,
  LINK_MAX_PAYLOAD,
  LINK_PROTOCOL_VERSION,
  LINK_RELAY_HEAD_TIMEOUT_MS,
  encodeLinkFrame,
  linkCompatible,
  parseLinkFrame,
  type LinkErrorCode,
  type LinkFrame,
  type LinkHello,
  type LinkReport,
  type LinkContribute,
  type LinkContributeAck,
  type LinkPresence,
  type CommandKind,
  type LoadPoint,
} from "@wolfpack/protocol";
import { normaliseMachine } from "@wolfpack/client/node";
import type { AuthIdentity } from "../auth/auth.js";
import type { Registry } from "./registry.js";

export interface LinkTimers {
  heartbeatMs: number;
  deadAfterMs: number;
  helloTimeoutMs: number;
  /** Asleep -> offline after this long without a reconnect. Default 12h. */
  asleepOfflineMs: number;
  /** Relay: how long a tunnelled request may wait for the worker's `res` head. Default LINK_RELAY_HEAD_TIMEOUT_MS. */
  relayHeadTimeoutMs: number;
}

export interface LinkOptions {
  authenticate: (req: IncomingMessage) => AuthIdentity | null;
  /** Why `authenticate` refused a request that carried a valid-looking token (a refused legacy host token): the upgrade 401 then carries it as a JSON body. */
  refusalOf?: (req: IncomingMessage) => { message: string; reason: string } | undefined;
  registry: Registry;
  /** Is this machine declared in the pack? A hello or wolf claim from an explicitly machine-scoped token is refused when it is not (a legacy scope-less host token may still introduce its machine). */
  machineInPack?: (hostId: string) => boolean;
  /** @internal TEST-ONLY: shrink the heartbeat / dead / hello timers. */
  timers?: Partial<LinkTimers>;
  log?: (m: string) => void;
  /** Contribution / receipt handlers (link-contributions.ts). Without them those frames are ignored. */
  contributions?: {
    onContribute: (hostId: string, f: LinkContribute) => LinkContributeAck | Promise<LinkContributeAck>;
    onReceiptAck: (hostId: string, id: string) => void;
  };
  /** A `report` frame arrived from a registered host (its machine = the hello's, undefined for an older worker). Setting this makes the welcome advertise `inventory` and `presence`. */
  onReport?: (hostId: string, machine: string | undefined, entries: LinkReport["entries"], wolves?: LinkReport["wolves"]) => void;
  /** Live load: the hub accepts `load` frames (the welcome says so) and a `load` frame arrived from a host whose hello had `liveLoad`. */
  onLoad?: (hostId: string, load: Extract<LinkFrame, { t: "load" }>["load"]) => void;
  onLoadHistory?: (hostId: string, now: number, points: LoadPoint[]) => void;
  /** A hello was accepted and the host is online; `liveLoad` = it can send load frames. */
  onHostReady?: (hostId: string, liveLoad: boolean) => void;
  /** A hello was accepted from `hostId` (used to record its pubkey). */
  onHello?: (hostId: string, hello: LinkHello) => void;
  /** A host's current link closed (not a replaced one). */
  onHostGone?: (hostId: string) => void;
  /** A relay frame (res/chunk/end/rerr, and the pause/resume flow control for request-body uploads) arrived from a registered host's live link. */
  onRelayFrame?: (hostId: string, epoch: number, frame: LinkFrame) => void;
  /** A cmd.result frame arrived from a registered host's live link. */
  onCommandResult?: (hostId: string, epoch: number, frame: Extract<LinkFrame, { t: "cmd.result" }>) => void;
  /** A registered link (identified by its epoch) closed, for whatever reason (including being replaced). */
  /** `dead`: the link was dropped for missing its heartbeats. */
  onDown?: (hostId: string, epoch: number, dead?: boolean) => void;
}

type PresenceListener = (hostId: string, presence: LinkPresence) => void;

export interface Link {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Close (4401) every link opened with this token. */
  closeByToken(tokenId: string): void;
  /** Close (4401) the link of this host, if any. */
  closeByHost(hostId: string): void;
  closeAll(): void;
  presence(hostId: string): LinkPresence;
  onPresence(l: PresenceListener): () => void;
  /** Send a frame to the host's live link. False when the host has no live link. `flushed` runs once the frame has left the socket buffer (or failed to): a streamed upload resumes from it. */
  sendToHost(hostId: string, frame: LinkFrame, flushed?: () => void): boolean;
  /**
   * Hint every connected host with a non-retired wolf subscribed to `domain` (per the registry) that the domain moved to `rev`.
   * Returns the host ids notified. Hosts outside the union never get the frame.
   */
  pushKbChanged(domain: string, rev: number, epoch: string): string[];
  /** Resolves the wolf's host from the registry and sends. */
  sendToWolf(wolf: string, frame: LinkFrame): boolean;
  /** Identity of the host's live link (changes on every reconnect); undefined when there is none. */
  epoch(hostId: string): number | undefined;
  /** The machine the host last reported in its hello (kept while it is offline); undefined for an older worker. */
  machine(hostId: string): string | undefined;
  /** Command kinds the host advertised in its hello (empty for an older worker or an offline host). */
  commands(hostId: string): readonly CommandKind[];
  /** The host's hello said it accepts a streamed request body (`req.streamBody`). False for an older worker or an offline host. */
  relayBody(hostId: string): boolean;
  /** Bytes queued on the host's socket and not yet flushed (0 when offline): the hub holds a streamed upload while this is high. */
  buffered(hostId: string): number;
  /** Host ids with a live link whose hello had `liveLoad`. */
  liveLoadHosts(): string[];
  loadHistory(hostId: string): boolean;
  readonly relayHeadTimeoutMs: number;
}

interface Conn {
  ws: WebSocket;
  tokenId: string;
  hostId: string;
  /** The token names its scope itself (machine:<id>), so its machine must already be in the pack. */
  scoped: boolean;
  hello?: LinkHello;
  sleeping: boolean;
  /** Last time a frame other than ping/pong/sleep arrived (ms), 0 = never. */
  activeAt: number;
  /** When the sleep frame arrived (ms). */
  sleptAt: number;
  bye: boolean;
  /** Why the hub itself closed it (revoke / replaced / shutdown): presence is then decided by that, not by the laptop flag. */
  hubClosed: boolean;
  helloTimer?: NodeJS.Timeout;
  pingTimer?: NodeJS.Timeout;
  deadTimer?: NodeJS.Timeout;
  queue: Promise<void>;
  epoch: number;
  downNotified?: boolean;
  /** Dropped by the dead-link timer (no heartbeat / pong in time). */
  dead?: boolean;
}

export function createLink(opts: LinkOptions): Link {
  const t: LinkTimers = {
    heartbeatMs: LINK_HEARTBEAT_MS,
    deadAfterMs: LINK_DEAD_AFTER_MS,
    helloTimeoutMs: LINK_HELLO_TIMEOUT_MS,
    asleepOfflineMs: LINK_ASLEEP_OFFLINE_MS,
    relayHeadTimeoutMs: LINK_RELAY_HEAD_TIMEOUT_MS,
    ...opts.timers,
  };
  let epochs = 0;
  const log = opts.log ?? ((m: string) => console.log(m));
  const wss = new WebSocketServer({ noServer: true, maxPayload: LINK_HELLO_MAX_PAYLOAD });
  const conns = new Set<Conn>();
  const byHost = new Map<string, Conn>();
  const states = new Map<string, LinkPresence>();
  const listeners = new Set<PresenceListener>();
  const asleepTimers = new Map<string, NodeJS.Timeout>();
  /** Domains the registry grants each host (union over its non-retired wolves), sorted; ONE registry read. Undefined when the read fails (never treated as "no grants"). */
  const grantedAll = (): Map<string, string[]> | undefined => {
    try {
      const by = new Map<string, Set<string>>();
      for (const w of opts.registry.list("wolves") as { host?: string; domains?: string[]; status?: string }[]) {
        if (!w.host || w.status === "retired") continue;
        if (!by.has(w.host)) by.set(w.host, new Set());
        for (const d of w.domains ?? []) by.get(w.host)!.add(d);
      }
      return new Map([...by].map(([h, set]) => [h, [...set].sort()] as const));
    } catch (e) {
      log(`hubd: link: registry read failed while computing KB grants (${(e as Error).message}); nothing sent`);
      return undefined;
    }
  };
  /** What each live host was last told, so a grants frame goes out only when the union really changed. Pruned on disconnect. */
  const sentGrants = new Map<string, string>();
  const machines = new Map<string, string>();
  const pushGrants = (hostIds: Iterable<string>) => {
    const all = grantedAll();
    if (!all) return; // skip: never send or cache [] on error
    for (const hostId of hostIds) {
      const c = byHost.get(hostId);
      if (!c || !c.hello || c.ws.readyState !== c.ws.OPEN) continue;
      const domains = all.get(hostId) ?? [];
      const key = JSON.stringify(domains);
      if (sentGrants.get(hostId) === key) continue;
      sentGrants.set(hostId, key);
      send(c, { t: "grants", domains });
    }
  };
  const offChange = opts.registry.onChange(() => pushGrants([...byHost.keys()]));
  const q = (v: unknown) => JSON.stringify(String(v).slice(0, 64)); // log-safe

  const setPresence = (hostId: string, p: LinkPresence) => {
    if ((states.get(hostId) ?? "offline") === p) return;
    states.set(hostId, p);
    clearTimeout(asleepTimers.get(hostId));
    asleepTimers.delete(hostId);
    if (p === "asleep") {
      const tm = setTimeout(() => {
        asleepTimers.delete(hostId);
        // A live link that has been active since the sleep frame is not asleep, whatever the timer says.
        const live = byHost.get(hostId);
        if (live && live.ws.readyState === live.ws.OPEN && live.activeAt > live.sleptAt) return setPresence(hostId, "online");
        setPresence(hostId, "offline");
      }, t.asleepOfflineMs);
      tm.unref();
      asleepTimers.set(hostId, tm);
    }
    for (const l of [...listeners]) {
      try {
        l(hostId, p);
      } catch (e) {
        log(`hubd: presence listener failed: ${(e as Error).message}`);
      }
    }
  };
  const send = (c: Conn, f: LinkFrame, flushed?: () => void) => {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(encodeLinkFrame(f), flushed ? () => flushed() : undefined);
  };
  const sendError = (c: Conn, code: LinkErrorCode, message?: string, details?: Record<string, string | number>) =>
    send(c, { t: "error", code, ...(message ? { message } : {}), ...(details ? { details } : {}) });
  const clearTimers = (c: Conn) => {
    clearTimeout(c.helloTimer);
    clearInterval(c.pingTimer);
    clearTimeout(c.deadTimer);
  };
  const hubClose = (c: Conn, code: number, reason: string) => {
    c.hubClosed = true;
    try {
      c.ws.close(code, reason);
    } catch {
      /* already closing */
    }
    // A peer that never answers the close handshake must not linger.
    setTimeout(() => c.ws.terminate(), 2000).unref();
  };
  const armDead = (c: Conn) => {
    clearTimeout(c.deadTimer);
    c.deadTimer = setTimeout(() => {
      log(`hubd: link ${c.hostId}: no heartbeat for ${t.deadAfterMs}ms; dropping`);
      c.dead = true;
      c.ws.terminate();
    }, t.deadAfterMs);
    c.deadTimer.unref();
  };

  function onClose(c: Conn, code: number) {
    clearTimers(c);
    conns.delete(c);
    if (c.hello && !c.downNotified) {
      c.downNotified = true;
      try {
        opts.onDown?.(c.hostId, c.epoch, c.dead === true);
      } catch (e) {
        log(`hubd: link ${c.hostId}: onDown failed: ${(e as Error).message}`);
      }
    }
    if (byHost.get(c.hostId) !== c) return; // replaced or never registered: presence belongs to the newer link
    byHost.delete(c.hostId);
    sentGrants.delete(c.hostId);
    machines.delete(c.hostId);
    opts.onHostGone?.(c.hostId);
    const laptop = c.hello?.laptop ?? false;
    const asleep = !c.hubClosed && (c.sleeping || ((code === 1000 || c.bye) && laptop));
    setPresence(c.hostId, asleep ? "asleep" : "offline");
  }

  async function onHello(c: Conn, h: LinkHello) {
    clearTimeout(c.helloTimer);
    if (!linkCompatible(h.v)) return versionMismatch(c, h.v);
    if (h.hostId !== c.hostId) {
      sendError(c, "unauthorized", "hello.hostId does not match the token");
      return hubClose(c, LINK_CLOSE.unauthorized, "unauthorized");
    }
    if (c.scoped && opts.machineInPack && !opts.machineInPack(c.hostId)) {
      sendError(c, "unauthorized", "this machine is not in the pack");
      return hubClose(c, LINK_CLOSE.unauthorized, "unauthorized");
    }
    // Register FIRST: if that fails the existing connection (if any) stays untouched and this one is dropped.
    let result: { retired: string[]; rejected: string[]; domainMismatch: { wolf: string; reported: string[]; granted: string[] }[] };
    try {
      result = await opts.registry.applyHello(c.hostId, h.wolves);
    } catch (e) {
      log(`hubd: link ${c.hostId}: registering hello failed: ${(e as Error).message}`);
      sendError(c, "internal", "could not register this host");
      return hubClose(c, 1011, "register failed");
    }
    if (c.ws.readyState !== c.ws.OPEN) return;
    const old = byHost.get(c.hostId);
    if (old && old !== c) {
      sendError(old, "replaced");
      hubClose(old, LINK_CLOSE.replaced, "replaced");
    }
    byHost.set(c.hostId, c);
    c.hello = h;
    try {
      opts.onHello?.(c.hostId, h);
    } catch (e) {
      log(`hubd: link ${c.hostId}: onHello failed: ${(e as Error).message}`);
    }
    const machine = normaliseMachine(h.machine);
    if (machine) machines.set(c.hostId, machine);
    else machines.delete(c.hostId); // an older worker reconnecting clears the stale value
    // Hello accepted: now allow full-size frames (ws keeps the limit on the receiver; there is no public setter).
    const receiver = (c.ws as unknown as { _receiver?: { _maxPayload?: number } })._receiver;
    if (receiver && typeof receiver._maxPayload === "number") receiver._maxPayload = LINK_MAX_PAYLOAD;
    else
      log(
        `hubd: WARNING link ${c.hostId}: ws internals changed (no _receiver._maxPayload); this connection stays limited to ${LINK_HELLO_MAX_PAYLOAD} bytes per frame`,
      );
    if (result.rejected.length) log(`hubd: link ${c.hostId}: rejected wolves ${result.rejected.map(q).join(", ")}`);
    const all = grantedAll();
    const granted = all ? (all.get(c.hostId) ?? []) : undefined;
    send(c, {
      t: "welcome",
      v: LINK_PROTOCOL_VERSION,
      heartbeatMs: t.heartbeatMs,
      deadAfterMs: t.deadAfterMs,
      retired: result.retired,
      rejected: result.rejected,
      domainMismatch: result.domainMismatch,
      hubRevisions: {},
      ...(granted ? { grantedDomains: granted } : {}),
      ...(opts.onReport ? { inventory: true, presence: true, instances: true } : {}),
      ...(opts.onLoad ? { liveLoad: true } : {}),
      ...(opts.onLoadHistory ? { loadHistory: true } : {}),
    });
    if (granted) sentGrants.set(c.hostId, JSON.stringify(granted));
    else sentGrants.delete(c.hostId);
    setPresence(c.hostId, "online");
    try {
      opts.onHostReady?.(c.hostId, h.liveLoad === true);
    } catch (e) {
      log(`hubd: link ${c.hostId}: onHostReady failed: ${(e as Error).message}`);
    }
    let n = 0;
    c.pingTimer = setInterval(() => send(c, { t: "ping", n: ++n }), t.heartbeatMs);
    c.pingTimer.unref();
    armDead(c);
  }

  function versionMismatch(c: Conn, v: unknown) {
    clearTimeout(c.helloTimer);
    sendError(c, "version_mismatch", `hub speaks link protocol ${LINK_PROTOCOL_VERSION}, worker sent ${String(v).slice(0, 12)}`, {
      supported: LINK_PROTOCOL_VERSION,
    });
    hubClose(c, LINK_CLOSE.incompatible, "incompatible");
  }

  async function onFrame(c: Conn, text: string) {
    if (!c.hello) {
      // Version check before the full parse, so a future hello shape still gets "hub incompatible".
      try {
        const raw = JSON.parse(text) as { t?: unknown; v?: unknown };
        if (raw && raw.t === "hello" && typeof raw.v === "number" && !linkCompatible(raw.v)) return versionMismatch(c, raw.v);
      } catch {
        /* fall through to the normal parse error */
      }
    }
    const p = parseLinkFrame(text);
    if (!p.ok) return sendError(c, "bad_frame", p.reason);
    const f = p.frame;
    if (!c.hello) {
      if (f.t === "hello") return onHello(c, f);
      return sendError(c, "bad_frame", "hello expected first");
    }
    if (byHost.get(c.hostId) !== c) return;
    armDead(c);
    if (f.t !== "ping" && f.t !== "pong" && f.t !== "sleep" && f.t !== "bye") {
      // Real activity: an asleep host that is sending work frames is not asleep.
      c.activeAt = Date.now();
      if (c.sleeping) {
        c.sleeping = false;
        setPresence(c.hostId, "online");
      }
    }
    switch (f.t) {
      case "hello":
        return sendError(c, "bad_frame", "duplicate hello");
      case "ping":
        return send(c, { t: "pong", n: f.n });
      case "sleep":
        c.sleeping = true;
        c.sleptAt = Date.now();
        return setPresence(c.hostId, "asleep");
      case "bye":
        c.bye = true;
        return;
      case "wolf.add":
        {
          if (c.scoped && opts.machineInPack && !opts.machineInPack(c.hostId)) return sendError(c, "rejected", "this machine is not in the pack");
          const r = await opts.registry.addWolf(c.hostId, f.wolf);
          if (r !== "ok") {
            log(`hubd: link ${c.hostId}: wolf ${q(f.wolf.name)} not registered (${r})`);
            sendError(c, "rejected", `${f.wolf.name}: ${r}`);
          }
          pushGrants([c.hostId]); // a wolf attached: its granted domains join the union
        }
        return;
      case "wolf.remove":
        return opts.registry.removeWolf(c.hostId, f.name);
      case "workspace.instances":
        return opts.registry.setInstances(c.hostId, f.instances); // hostId is the link token's, never the frame's
      case "load":
        return c.hello.liveLoad === true ? opts.onLoad?.(c.hostId, f.load) : undefined;
      case "load.history":
        return c.hello.loadHistory === true ? opts.onLoadHistory?.(c.hostId, f.now, f.points) : undefined;
      case "report":
        return opts.onReport?.(c.hostId, machines.get(c.hostId), f.entries, f.wolves);
      case "contribute":
        if (opts.contributions) send(c, await opts.contributions.onContribute(c.hostId, f));
        return;
      case "receipt.ack":
        return opts.contributions?.onReceiptAck(c.hostId, f.id);
      case "cmd.result":
        return opts.onCommandResult?.(c.hostId, c.epoch, f);
      case "res":
      case "chunk":
      case "end":
      case "rerr":
      case "pause":
      case "resume":
        return opts.onRelayFrame?.(c.hostId, c.epoch, f);
      default:
        return; // pong, req/cancel (hub-originated only): nothing to do
    }
  }

  function connect(ws: WebSocket, id: AuthIdentity & { tokenId: string; hostId: string }) {
    const c: Conn = {
      ws,
      tokenId: id.tokenId,
      hostId: id.hostId,
      scoped: id.explicitScope === true,
      sleeping: false,
      activeAt: 0,
      sleptAt: 0,
      bye: false,
      hubClosed: false,
      queue: Promise.resolve(),
      epoch: ++epochs,
    };
    conns.add(c);
    c.helloTimer = setTimeout(() => hubClose(c, LINK_CLOSE.noHello, "no hello"), t.helloTimeoutMs);
    c.helloTimer.unref();
    ws.on("message", (data, isBinary) => {
      if (isBinary) return sendError(c, "bad_frame", "text frames only");
      const text = data.toString();
      c.queue = c.queue.then(() => onFrame(c, text)).catch((e) => log(`hubd: link ${c.hostId}: frame failed: ${(e as Error).message}`));
    });
    ws.on("close", (code) => onClose(c, code));
    ws.on("error", () => {});
  }

  const reject = (socket: Duplex, status: string, body?: unknown) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    socket.write(
      `HTTP/1.1 ${status}\r\nConnection: close\r\n${text ? "Content-Type: application/json\r\n" : ""}Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
    );
    socket.destroy();
  };

  function sendToHost(hostId: string, frame: LinkFrame, flushed?: () => void): boolean {
    const c = byHost.get(hostId);
    if (!c || c.ws.readyState !== c.ws.OPEN) return false;
    send(c, frame, flushed);
    return true;
  }

  function pushKbChanged(domain: string, rev: number, epoch: string): string[] {
    const hosts = new Set<string>();
    try {
      for (const w of opts.registry.list("wolves") as { host?: string; domains?: string[]; status?: string }[]) {
        if (w.host && w.status !== "retired" && (w.domains ?? []).includes(domain)) hosts.add(w.host);
      }
    } catch {
      return [];
    }
    const sent: string[] = [];
    for (const h of hosts) if (sendToHost(h, { t: "kb.changed", domain, rev, epoch })) sent.push(h);
    return sent;
  }

  return {
    handleUpgrade(req, socket, head) {
      socket.on("error", () => {});
      const id = opts.authenticate(req);
      if (!id) {
        const why = opts.refusalOf?.(req);
        return reject(socket, "401 Unauthorized", why ? { code: "unauthorized", message: why.message, details: { reason: why.reason } } : undefined);
      }
      if (id.kind !== "worker" || !id.hostId || !id.tokenId) return reject(socket, "403 Forbidden");
      if (id.scope?.kind === "wolf") return reject(socket, "403 Forbidden"); // the machine link speaks for the machine: only a machine or legacy host token opens it
      const ident = id as AuthIdentity & { tokenId: string; hostId: string };
      wss.handleUpgrade(req, socket, head, (ws) => connect(ws, ident));
    },
    closeByToken(tokenId) {
      for (const c of [...conns]) {
        if (c.tokenId !== tokenId) continue;
        sendError(c, "unauthorized", "token revoked");
        hubClose(c, LINK_CLOSE.unauthorized, "revoked");
      }
    },
    closeByHost(hostId) {
      for (const c of [...conns]) {
        if (c.hostId !== hostId) continue;
        sendError(c, "unauthorized");
        hubClose(c, LINK_CLOSE.unauthorized, "closed");
      }
    },
    closeAll() {
      for (const c of [...conns]) hubClose(c, 1001, "hub shutting down");
      for (const c of [...conns]) setTimeout(() => c.ws.terminate(), 200).unref();
      for (const tm of asleepTimers.values()) clearTimeout(tm);
      asleepTimers.clear();
      wss.close();
      offChange();
    },
    presence: (hostId) => states.get(hostId) ?? "offline",
    onPresence(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    sendToHost,
    liveLoadHosts: () => [...byHost].filter(([, c]) => c.hello?.liveLoad === true && c.ws.readyState === c.ws.OPEN).map(([h]) => h),
    loadHistory: (hostId) => byHost.get(hostId)?.hello?.loadHistory === true,
    epoch: (hostId) => byHost.get(hostId)?.epoch,
    machine: (hostId) => machines.get(hostId),
    commands: (hostId) => byHost.get(hostId)?.hello?.commands ?? [],
    relayBody: (hostId) => byHost.get(hostId)?.hello?.relayBody === true,
    buffered: (hostId) => byHost.get(hostId)?.ws.bufferedAmount ?? 0,
    relayHeadTimeoutMs: t.relayHeadTimeoutMs,
    pushKbChanged,
    sendToWolf(wolf, frame) {
      try {
        const host = (opts.registry.get("wolves", wolf) as { host?: string }).host;
        return host ? sendToHost(host, frame) : false;
      } catch {
        return false;
      }
    },
  };
}
