/**
 * Console relay: the hub tunnels a console's wolf-scoped /v1 request to the host that owns the wolf, over that host's link, and streams
 * the answer back. One socket carries many requests (ids `h-<n>`): `req` out; `res` (head), `chunk`* (base64 body) and `end`, or `rerr`, back.
 *
 * - Routing: wolf NAME (the :name path segment; ids stay internal) -> registry host -> live link. A wolf that is unknown/retired is 404; a host that is not `online` (asleep, offline, or
 *   no wolf host) fails AT ONCE with 503 and a message + `details.presence` naming the state. Nothing is queued.
 * - Cancel: the HTTP client going away sends `cancel` to the worker. A dropped/replaced link fails every in-flight request of that link
 *   (503 before the head; the response is destroyed after it, so a stream ends like a lost connection).
 * - Backpressure: per-request `pause`/`resume` frames (above LINK_RELAY_PAUSE_HIGH queued on the client's response); a worker that ignores
 *   pause is cut off at the hard caps below. A client whose socket makes no progress for the stall window is cut off too.
 * - A `res` head must arrive within `headTimeoutMs` (default 30s): else 504 and `cancel`.
 * The caller (server.ts) authenticates and refuses worker tokens before calling `handle`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { StringDecoder } from "node:string_decoder";
import { randomUUID } from "node:crypto";
import {
  THREAD_RELAY_DEFAULTS,
  parseThreadFrame,
  type LinkThreadFrame,
  type ThreadRelaySettings,
  LINK_RELAY_CHUNK_BYTES,
  LINK_RELAY_HARD_SLACK,
  LINK_RELAY_HOST_BUFFERED,
  LINK_RELAY_MAX_BODY,
  LINK_RELAY_PAUSE_HIGH,
  LINK_RELAY_MAX_INFLIGHT,
  PROTOCOL_VERSION_HEADER,
  V1_ERROR_STATUS,
  GENERIC_CODE_BY_STATUS,
  LEGACY_TO_V1_CODE,
  type V1ErrorCode,
  type LinkFrame,
} from "@wolfpack/protocol";
import { HubError } from "../../errors.js";
import { createThreadRing, parseCursor } from "./thread-ring.js";
import type { Link } from "../../link.js";
import type { Registry } from "../../registry.js";

/**
 * Flow control: above PAUSE_HIGH queued on a client's response the hub sends `pause` (once per paused state); when the response drains
 * it sends `resume`. A worker that ignores pause is cut off at the hard caps: PAUSE_HIGH + HARD_SLACK per request, LINK_RELAY_HOST_BUFFERED summed per host.
 * The no-progress timer cuts a response only when its socket stops moving bytes for DRAIN_STALL_MS; a slow but advancing reader is never cut.
 */
const RELAY_HARD_BUFFERED = LINK_RELAY_PAUSE_HIGH + LINK_RELAY_HARD_SLACK;
const RELAY_MAX_BUFFERED_HOST = LINK_RELAY_HOST_BUFFERED;
/** Max chars of one unfinished SSE block the thread path buffers before it rejects the machine's stream. */
const SSE_BLOCK_MAX = 1024 * 1024;
/** Cross-wolf list: concurrent per-wolf requests, and the largest per-wolf answer the hub collects. */
const FANOUT_CONCURRENCY = 8;
const COLLECT_MAX_BYTES = 4 * 1024 * 1024;
/** Request headers that never cross the link (credentials of the hub hop, hop-by-hop, framing). */
const DROP_REQ = new Set(["authorization", "x-api-key", "cookie", "host", "connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "content-length", "proxy-authorization", "x-wolfpack-actor", "expect"]);
const DROP_RES = (k: string) => ["connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "proxy-authenticate", "proxy-authorization", "content-length", "set-cookie", "set-cookie2", "host"].includes(k) || k.startsWith("access-control-");

interface Pending {
  res: ServerResponse;
  hostId: string;
  epoch: number;
  started: boolean;
  done: boolean;
  headTimer?: NodeJS.Timeout;
  stallTimer?: NodeJS.Timeout;
  /** An error answer (status 400 and up) held back until its end, to be re-sent as the v1 envelope. */
  err?: { status: number; headers: Record<string, string>; chunks: Buffer[]; size: number };
  /** Set for routes whose answer is reshaped to the v1 body (an older wolfd answers another shape); the 2xx answer is held whole, then re-sent. */
  reshape?: (body: unknown) => unknown;
  held?: { status: number; headers: Record<string, string>; chunks: Buffer[]; size: number };
  /** A `pause` is outstanding (no `resume` sent yet). */
  paused?: boolean;
  drainWatch?: boolean;
  /** Socket bytes written when the stall timer was last armed. */
  stallMark?: number;
  /** A streamed upload (client -> machine) in progress. */
  up?: { stop: () => void; setMachinePaused: (on: boolean) => void };
}

/** A streamed upload holds the client's body while this many bytes sit unflushed on the machine's socket, and restarts below the low mark. */
const UPLOAD_HIGH = 1024 * 1024;
const UPLOAD_LOW = 256 * 1024;
/** A machine's error body (before an event stream's head) is relayed whole up to this size; over it the client gets 502. */
const ERR_BODY_MAX = 64 * 1024;
/** The unavailable-wolves header: percent-encoded JSON, at most this many entries, each message cut to this many characters. */
const UNAVAILABLE_MAX_ENTRIES = 50;
const UNAVAILABLE_MAX_MESSAGE = 120;
/**
 * A wolfd released before the v1 page shape (e.g. 0.9.0-main.10) answers the children list as `{threads}`; the SDK reads `{items, next}`
 * (listThreads reshapes the same way). The other thread routes of that wolfd already match the v1 schemas (checked against
 * wolfd/v0.9.0-main.10: thread detail, PATCH, submit, card answer and skip), so only this one is reshaped.
 */
const CHILDREN_PATH = /^\/v1\/threads\/[^/?]+\/children(\?|$)/;
function reshapeFor(path: string): ((body: unknown) => unknown) | undefined {
  if (!CHILDREN_PATH.test(path)) return undefined;
  return (body) => {
    const b = body as { items?: unknown; threads?: unknown } | null;
    const list = Array.isArray(b?.items) ? b.items : b?.threads;
    if (!Array.isArray(list)) throw new Error("no list");
    return { items: list, next: null };
  };
}

function encodeUnavailable(list: ThreadListEntry[]): string {
  const cut = list.slice(0, UNAVAILABLE_MAX_ENTRIES).map((e) => (e.error === undefined ? e : { ...e, error: e.error.slice(0, UNAVAILABLE_MAX_MESSAGE) }));
  return encodeURIComponent(JSON.stringify(cut));
}
const UPLOAD_PATH = /^\/v1\/threads\/[^/?#]+\/attachments\/?(\?.*)?$/;

/** One client stream on a shared thread upstream. `last` is the newest frame it was sent; frames at or before it (same boot) are never sent again. */
interface Sub {
  res: ServerResponse;
  last?: { boot: string; seq: number };
  lastCursor?: string;
  lastWrite: number;
  headSent: boolean;
  closed: boolean;
  pingTimer?: NodeJS.Timeout;
  stallTimer?: NodeJS.Timeout;
  /** Replay frames not yet written (the client is draining them); live frames queue behind them. */
  backlog?: string[];
  backlogBytes: number;
  backlogCap: number;
  /** Largest oversize frame (a snapshot) written since the socket last drained: allowed on top of stallBytes (see noteBig). */
  bigMax: number;
}

/** The one upstream stream per live thread (hub -> machine, over the link) fanned out to its subscribers, with the resume ring. */
interface Upstream {
  key: string;
  id: string;
  hostId: string;
  epoch: number;
  wolf: string;
  path: string;
  reqHeaders: Record<string, string>;
  /** Cursor this upstream was opened with (the first subscriber's), if any. */
  startCursor?: string;
  subs: Set<Sub>;
  ring: ReturnType<typeof createThreadRing>;
  started: boolean;
  done: boolean;
  headers?: Record<string, string>;
  sse?: { buf: string; decoder: StringDecoder };
  /** A non-200 or non-SSE answer: collected (bounded) and relayed to the waiting subscribers. */
  err?: { status: number; type: string; chunks: Buffer[]; size: number };
  headTimer?: NodeJS.Timeout;
  idleTimer?: NodeJS.Timeout;
}

/** A wolf the cross-wolf list could not read: its host is offline or asleep (from presence), or it is up but did not answer (`error`). */
export interface ThreadListEntry {
  wolf: string;
  presence: "online" | "asleep" | "offline";
  error?: string;
}

/** A buffered request the hub makes itself (no client response): used by the cross-wolf thread list. */
type CollectResult = { ok: true; status: number; body: Buffer } | { ok: false; code: "machine_timeout" | "offline" | "error"; message: string };
interface Collector {
  hostId: string;
  epoch: number;
  status?: number;
  chunks: Buffer[];
  size: number;
  timer?: NodeJS.Timeout;
  settle: (r: CollectResult) => void;
}

export interface Relay {
  /** `path` is pathname+search of the URL the caller routed on; it is what crosses the link. */
  handle(req: IncomingMessage, res: ServerResponse, wolf: string, path: string, body?: Buffer): Promise<void>;
  /**
   * The frame-aware path for /v1/threads routes: same placement and presence rules as `handle`; with `stream` a 200 SSE answer is split into
   * blocks and each is parsed as a thread frame before it reaches the client (a malformed one ends the stream).
   */
  handleThread(req: IncomingMessage, res: ServerResponse, wolf: string, path: string, opts?: { stream?: boolean; /** A body the caller already read and validated; sent instead of reading `req`. */ body?: Buffer }): Promise<void>;
  /** Cross-wolf GET /v1/threads: asks every wolf on an online host concurrently, merges, and reports the others from presence. */
  listThreads(res: ServerResponse, search: URLSearchParams): Promise<void>;
  /**
   * The same bounded fan-out for the hub's own reads (needs-you): GET each of `paths(wolf)` from every wolf on an online host. A wolf answers when all
   * its paths answer 200 with JSON; otherwise it is `unavailable`. `wolves` lists every non-retired wolf in the registry.
   */
  readWolves(paths: (wolf: string) => string[], opts?: { deadlineMs?: number }): Promise<{ answers: Map<string, unknown[]>; unavailable: string[]; wolves: string[] }>;
  onFrame(hostId: string, epoch: number, f: LinkFrame): void;
  onDown(hostId: string, epoch: number, dead?: boolean): void;
  inflight(): number;
}

export function createRelay(o: { link: Link; registry: Registry; bodyTimeoutMs?: number; /** Thread relay settings over THREAD_RELAY_DEFAULTS (hub option `threadRelay`); `headTimeoutMs` set here overrides the link's. */ thread?: Partial<ThreadRelaySettings>; /** Called for each thread stream event the relay parses (a console is watching): `type` and the thread id of the frame. Must not throw. */ onThreadEvent?: (wolf: string, threadId: string, type: string) => void; /** @internal TEST-ONLY */ stallMs?: number; /** @internal TEST-ONLY: per-host cap override */ hostBuffered?: number; log?: (m: string) => void }): Relay {
  const settings: ThreadRelaySettings = { ...THREAD_RELAY_DEFAULTS, ...o.thread };
  const stallMs = o.stallMs ?? settings.stallMs;
  const headTimeoutMs = o.thread?.headTimeoutMs ?? o.link.relayHeadTimeoutMs;
  const collectors = new Map<string, Collector>();
  const hostCap = o.hostBuffered ?? RELAY_MAX_BUFFERED_HOST;
  const pending = new Map<string, Pending>();
  const ups = new Map<string, Upstream>();
  const upById = new Map<string, Upstream>();
  const perHost = new Map<string, number>();
  const log = o.log ?? ((m: string) => console.log(m));
  let n = 0;

  const bump = (host: string, d: number) => perHost.set(host, Math.max(0, (perHost.get(host) ?? 0) + d));

  function envelope(res: ServerResponse, status: number, code: V1ErrorCode, message: string, retryable: boolean, details?: Record<string, string>): void {
    if (res.headersSent) return void res.destroy();
    sendV1Error(res, code, message, details, {}, status);
  }

  /** The one writer of an error answer: the v1 envelope with its code's status. A relayed engine_error that was a 503 is a machine that is not reachable. */
  function sendV1Error(res: ServerResponse, code: V1ErrorCode, message: string, details?: Record<string, unknown>, headers: Record<string, string> = {}, relayedStatus?: number): void {
    if (code === "engine_error" && relayedStatus === 503) code = "machine_offline";
    const body = JSON.stringify({ error: { code, message, ...(details ? { details } : {}), requestId: randomUUID() } });
    res.writeHead(V1_ERROR_STATUS[code], { ...headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
    res.end(body);
  }

  /**
   * A worker's held error answer as the hub's v1 envelope. Accepts the envelope `{error: {code, message, details?}}` and the flat body
   * `{code, message, retryable?, details?}` that wolfd and workerd still send: flat bodies stay accepted (cross-version) until wolfd/workerd send the envelope (follow-up lane 5).
   * A flat legacy code maps through LEGACY_TO_V1_CODE (unauthorized, request_forbidden, memory_busy, thread_running, request_pending keep their reason).
   * A body with no known code keeps its status with the generic code for it.
   */
  function relayWorkerError(res: ServerResponse, status: number, parsed: unknown, headers: Record<string, string> = {}): void {
    const o = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
    const src = (o.error && typeof o.error === "object" ? o.error : o) as { code?: unknown; message?: unknown; details?: unknown };
    const raw = typeof src.code === "string" ? src.code : "";
    let details = src.details && typeof src.details === "object" ? ({ ...(src.details as Record<string, unknown>) } as Record<string, unknown>) : undefined;
    const mapped = Object.prototype.hasOwnProperty.call(LEGACY_TO_V1_CODE, raw) ? LEGACY_TO_V1_CODE[raw] : undefined;
    let code: V1ErrorCode;
    if (mapped) {
      code = mapped.code;
      if (mapped.reason) details = { ...details, reason: mapped.reason };
    } else if (raw in V1_ERROR_STATUS) code = raw as V1ErrorCode;
    else code = GENERIC_CODE_BY_STATUS[status] ?? (status >= 500 ? "engine_error" : "invalid_request");
    const message = typeof src.message === "string" ? src.message : typeof o.error === "string" ? o.error : `HTTP ${status}`;
    if (!mapped && !(raw in V1_ERROR_STATUS)) {
      // An unknown code keeps the incoming status.
      const body = JSON.stringify({ error: { code, message, ...(details ? { details } : {}), requestId: randomUUID() } });
      res.writeHead(status, { ...headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      return void res.end(body);
    }
    sendV1Error(res, code, message, details, headers, status);
  }

  function finish(id: string, p: Pending): void {
    if (p.done) return;
    p.done = true;
    p.up?.stop();
    clearTimeout(p.headTimer);
    clearTimeout(p.stallTimer);
    pending.delete(id);
    bump(p.hostId, -1);
  }

  /** Stop a request on our side and tell the worker. */
  function abort(id: string, p: Pending, fail?: () => void): void {
    if (p.done) return;
    finish(id, p);
    if (o.link.epoch(p.hostId) === p.epoch) o.link.sendToHost(p.hostId, { t: "cancel", id });
    fail?.();
  }

  function readBody(req: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      if (req.method === "GET" || req.method === "HEAD") {
        req.resume();
        return resolve(Buffer.alloc(0));
      }
      const declared = Number(req.headers["content-length"]);
      const tooBig = () => new HubError("invalid_request", `request body too large for the relay (limit ${LINK_RELAY_MAX_BODY} bytes)`);
      if (Number.isFinite(declared) && declared > LINK_RELAY_MAX_BODY) {
        req.resume();
        return reject(tooBig());
      }
      const chunks: Buffer[] = [];
      let size = 0;
      // One exit: clears the timer and removes every listener, whatever ended the read.
      const exit = (err: HubError | undefined, drain: boolean) => {
        clearTimeout(timer);
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("error", onError);
        req.on("error", () => {}); // a late socket error must not be unhandled
        if (drain) req.resume();
        if (err) reject(err);
        else resolve(Buffer.concat(chunks));
      };
      const onData = (c: Buffer) => {
        size += c.length;
        if (size > LINK_RELAY_MAX_BODY) return exit(tooBig(), true);
        chunks.push(c);
      };
      const onEnd = () => exit(undefined, false);
      const onError = () => exit(new HubError("invalid_request", "request aborted"), false);
      const timer = setTimeout(() => exit(new HubError("invalid_request", "timed out reading the request body"), true), o.bodyTimeoutMs ?? 10_000);
      req.on("data", onData);
      req.once("end", onEnd);
      req.once("error", onError);
    });
  }

  const handle = (req: IncomingMessage, res: ServerResponse, wolf: string, path: string, body?: Buffer) => start(req, res, wolf, path, false, body);
  const handleThread = (req: IncomingMessage, res: ServerResponse, wolf: string, path: string, opts?: { stream?: boolean; body?: Buffer }) => start(req, res, wolf, path, !!opts?.stream, opts?.body);

  async function start(req: IncomingMessage, res: ServerResponse, wolf: string, path: string, wantSse: boolean, preBody?: Buffer): Promise<void> {
    // Only origin-form paths cross the link (an absolute-form or `//host` target is never forwarded, whatever the worker does with it).
    if (!/^\/(?![/\\])[^\s\u0000-\u001f\u007f]*$/.test(path) || (req.url ?? "").startsWith("//") || !(req.url ?? "").startsWith("/")) {
      req.resume();
      throw new HubError("invalid_request", "request target must be origin-form");
    }
    let entry: { host?: string; status?: string };
    try {
      entry = o.registry.get("wolves", wolf) as { host?: string; status?: string };
    } catch {
      req.resume();
      throw new HubError("not_found", `unknown wolf: ${wolf.slice(0, 64)}`);
    }
    if (entry.status === "retired") {
      req.resume();
      throw new HubError("not_found", `wolf ${wolf.slice(0, 64)} is retired`);
    }
    const hostId = entry.host;
    // Fail at once (before reading any body) when the host cannot answer; the state is named.
    const presence = hostId ? o.link.presence(hostId) : "offline";
    const epoch = hostId ? o.link.epoch(hostId) : undefined;
    if (!hostId || presence !== "online" || epoch === undefined) {
      req.resume();
      const state = hostId ? presence : "offline";
      const why = hostId ? `host ${hostId} is ${state}` : "it has no connected host";
      return envelope(res, 503, "engine_error", `wolf ${wolf.slice(0, 64)} is ${state}: ${why}`, true, { presence: state, ...(hostId ? { host: hostId } : {}) });
    }
    if ((perHost.get(hostId) ?? 0) >= LINK_RELAY_MAX_INFLIGHT) {
      req.resume();
      return envelope(res, 503, "busy", `too many requests in flight to host ${hostId}`, true);
    }
    if (wantSse) return attachThread(req, res, hostId, epoch, wolf, path);
    if (req.method === "POST" && UPLOAD_PATH.test(path)) {
      const declared = req.headers["content-length"] === undefined ? NaN : Number(req.headers["content-length"]);
      // Refused from the declared length before the machine hears of it.
      if (Number.isFinite(declared) && declared > settings.attachmentMaxBytes) return refuseUpload(req, res, `attachment over the ${settings.attachmentMaxBytes} byte limit`);
      if (o.link.relayBody(hostId)) {
        if (uploads >= settings.maxUploads) {
          req.resume();
          return envelope(res, 503, "busy", "too many uploads in progress", true);
        }
        return streamUpload(req, res, hostId, epoch, wolf, path, Number.isFinite(declared) ? declared : undefined);
      }
      // An older machine cannot take a streamed body: only what fits the buffered relay path (<= LINK_RELAY_MAX_BODY) goes, whole.
      if (Number.isFinite(declared) && declared > LINK_RELAY_MAX_BODY) {
        req.resume();
        return envelope(res, 503, "engine_error", `wolf ${wolf.slice(0, 64)}'s machine must be updated to take attachments over ${LINK_RELAY_MAX_BODY} bytes`, false, { host: hostId });
      }
    }
    const body = preBody ?? (await readBody(req));
    // The link may have dropped while the body was read.
    if (o.link.presence(hostId) !== "online" || o.link.epoch(hostId) !== epoch) {
      const state = o.link.presence(hostId);
      return envelope(res, 503, "engine_error", `wolf ${wolf.slice(0, 64)} is ${state}: host ${hostId} is ${state}`, true, { presence: state, host: hostId });
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (DROP_REQ.has(k.toLowerCase()) || v === undefined) continue;
      headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
    }
    const id = `h-${++n}`;
    const p: Pending = { res, hostId, epoch, started: false, done: false, ...((req.method ?? "GET") === "GET" ? { reshape: reshapeFor(path) } : {}) };
    pending.set(id, p);
    bump(hostId, 1);
    // Client went away (or finished): stop the worker's work. `close` also fires after a normal end; abort() ignores a finished request.
    res.once("close", () => abort(id, p));
    p.headTimer = setTimeout(() => {
      log(`hubd: relay ${id} to ${hostId}: no response head in ${headTimeoutMs}ms; cancelling`);
      abort(id, p, () => envelope(res, 504, "machine_timeout", `wolf ${wolf.slice(0, 64)} did not answer in time`, true, { presence: "online", host: hostId }));
    }, headTimeoutMs);
    p.headTimer.unref();
    const sent = o.link.sendToHost(hostId, { t: "req", id, method: req.method ?? "GET", path, headers, wolf, ...(body.length ? { body: body.toString("base64") } : {}) });
    if (!sent) {
      finish(id, p);
      const state = o.link.presence(hostId);
      envelope(res, 503, "engine_error", `wolf ${wolf.slice(0, 64)} is ${state}: host ${hostId} is ${state}`, true, { presence: state, host: hostId });
    }
  }

  function refuseUpload(req: IncomingMessage, res: ServerResponse, message: string): void {
    req.resume();
    res.shouldKeepAlive = false;
    if (res.writableFinished) req.destroy();
    else res.once("finish", () => req.destroy());
    envelope(res, 413, "too_large", message, false);
  }

  /** One shared fallback timer for held uploads whose socket backlog is not cleared by their own flush callbacks (another upload's frames queued behind). Backs off 5 -> 100 ms. */
  const flushWaiters = new Set<() => void>();
  let flushTimer: NodeJS.Timeout | undefined;
  let flushDelay = 5;
  function waitForFlush(fn: () => void): void {
    flushWaiters.add(fn);
    if (flushTimer) return;
    flushTimer = setTimeout(function tick() {
      flushTimer = undefined;
      const fns = [...flushWaiters];
      flushWaiters.clear();
      for (const f of fns) f();
      if (flushWaiters.size) {
        flushDelay = Math.min(100, flushDelay * 2);
        flushTimer = setTimeout(tick, flushDelay);
        flushTimer.unref();
      } else flushDelay = 5;
    }, flushDelay);
    flushTimer.unref();
  }
  let uploads = 0;

  /**
   * Upload without buffering: `req` (streamBody) then the client's body as `chunk` frames (<= LINK_RELAY_CHUNK_BYTES each) and `end`.
   * The client's body is held (not read) while the machine's socket has UPLOAD_HIGH bytes unflushed or the machine sent `pause`; it resumes from the
   * flush callback of the frames sent (below UPLOAD_LOW), with one shared backed-off timer as fallback.
   * Timers: while the hub is reading, a silent client is cut after uploadIdleMs (408); the machine's head timer runs only once the body is complete
   * or the hub is held on the machine's socket backlog, and never while the machine's `pause` is outstanding (504 is for the machine alone).
   * Over the limit mid-stream (no/false Content-Length): `cancel` to the machine, 413 to the client, reading stops.
   */
  function streamUpload(req: IncomingMessage, res: ServerResponse, hostId: string, epoch: number, wolf: string, path: string, declared: number | undefined): void {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (DROP_REQ.has(k.toLowerCase()) || v === undefined) continue;
      headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
    }
    const id = `h-${++n}`;
    const p: Pending = { res, hostId, epoch, started: false, done: false };
    pending.set(id, p);
    bump(hostId, 1);
    uploads++;
    let total = 0;
    let seq = 0;
    let machinePaused = false;
    let heldOnBacklog = false;
    let complete = false;
    let idleTimer: NodeJS.Timeout | undefined;
    const armHead = () => {
      clearTimeout(p.headTimer);
      p.headTimer = undefined;
      if (p.started || p.done || machinePaused || !(complete || heldOnBacklog)) return;
      p.headTimer = setTimeout(() => {
        log(`hubd: relay ${id} to ${hostId}: no progress in ${headTimeoutMs}ms; cancelling`);
        abort(id, p, () => envelope(res, 504, "machine_timeout", `wolf ${wolf.slice(0, 64)} did not answer in time`, true, { presence: "online", host: hostId }));
      }, headTimeoutMs);
      p.headTimer.unref();
    };
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = undefined;
      if (p.done || complete || machinePaused || heldOnBacklog) return;
      idleTimer = setTimeout(() => {
        log(`hubd: relay ${id} to ${hostId}: client sent nothing in ${settings.uploadIdleMs}ms; cancelling`);
        abort(id, p, () => envelope(res, 408, "request_timeout", "the upload stalled: no data from the client", true));
      }, settings.uploadIdleMs);
      idleTimer.unref();
    };
    const pump = () => {
      if (p.done || complete) return;
      flushWaiters.delete(pump);
      heldOnBacklog = false;
      if (machinePaused) req.pause();
      else if (o.link.buffered(hostId) > (req.isPaused() ? UPLOAD_LOW : UPLOAD_HIGH)) {
        req.pause();
        heldOnBacklog = true;
        waitForFlush(pump);
      } else req.resume();
      armIdle();
    };
    const flushed = () => {
      if (p.done) return;
      pump();
      armHead(); // the socket moved: progress, so the machine's clock restarts
    };
    const onData = (c: Buffer) => {
      if (p.done) return;
      total += c.length;
      if (total > settings.attachmentMaxBytes) return abort(id, p, () => refuseUpload(req, res, `attachment over the ${settings.attachmentMaxBytes} byte limit`));
      for (let i = 0; i < c.length; i += LINK_RELAY_CHUNK_BYTES) {
        const part = c.subarray(i, i + LINK_RELAY_CHUNK_BYTES);
        if (!o.link.sendToHost(hostId, { t: "chunk", id, seq: seq++, enc: "b64", data: part.toString("base64") }, flushed)) return abort(id, p, () => envelope(res, 503, "engine_error", `host ${hostId} went away`, true));
      }
      pump();
      armHead();
    };
    const onEnd = () => {
      if (p.done) return;
      complete = true;
      clearTimeout(idleTimer);
      if (declared !== undefined && total !== declared) return abort(id, p, () => envelope(res, 400, "invalid_request", "request body shorter than its Content-Length", false));
      o.link.sendToHost(hostId, { t: "end", id });
      armHead();
    };
    const onGone = () => abort(id, p); // client aborted or errored mid-body: cancel
    p.up = {
      setMachinePaused: (on) => {
        machinePaused = on;
        pump();
        armIdle();
        armHead();
      },
      stop: () => {
        uploads--;
        clearTimeout(idleTimer);
        flushWaiters.delete(pump);
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("error", onGone);
        req.off("aborted", onGone);
        if (complete) return;
        // Early answer or cut-off with body left: discard the rest and drop the connection once the answer is out.
        req.on("error", () => {});
        req.resume();
        res.shouldKeepAlive = false;
        if (res.writableFinished) req.destroy();
        else res.once("finish", () => req.destroy());
      },
    };
    res.once("close", () => abort(id, p));
    armIdle();
    const sent = o.link.sendToHost(hostId, { t: "req", id, method: "POST", path, headers, wolf, streamBody: true, ...(declared !== undefined ? { contentLength: declared } : {}) });
    if (!sent) {
      finish(id, p);
      return envelope(res, 503, "engine_error", `wolf ${wolf.slice(0, 64)} is ${o.link.presence(hostId)}`, true, { host: hostId });
    }
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", onGone);
    req.once("aborted", onGone);
  }

  function onFrame(hostId: string, epoch: number, f: LinkFrame): void {
    if (f.t === "pause" || f.t === "resume") {
      const q = pending.get(f.id);
      if (q?.up && q.hostId === hostId && q.epoch === epoch) q.up.setMachinePaused(f.t === "pause");
      return;
    }
    if (f.t !== "res" && f.t !== "chunk" && f.t !== "end" && f.t !== "rerr") return;
    if (collectors.has(f.id)) return onCollectFrame(hostId, epoch, f);
    const up = upById.get(f.id);
    if (up) return onUpstreamFrame(up, hostId, epoch, f);
    const p = pending.get(f.id);
    // A frame for an unknown id (already cancelled/finished) or from another host's link is ignored: a worker can only answer its own requests.
    if (!p || p.hostId !== hostId || p.epoch !== epoch) return;
    const res = p.res;
    if (f.t === "res") {
      if (p.started) return;
      p.started = true;
      clearTimeout(p.headTimer);
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(f.headers)) if (!DROP_RES(k.toLowerCase()) && k.toLowerCase() !== PROTOCOL_VERSION_HEADER.toLowerCase()) out[k] = v;
      if (f.status >= 400) {
        // A worker's error answer is held until its end, then re-sent as the v1 envelope; its head is not sent yet.
        for (const k of Object.keys(out)) if (k.toLowerCase() === "content-type") delete out[k];
        p.err = { status: f.status, headers: out, chunks: [], size: 0 };
        return;
      }
      if (p.reshape) {
        for (const k of Object.keys(out)) if (k.toLowerCase() === "content-type") delete out[k];
        p.held = { status: f.status, headers: out, chunks: [], size: 0 };
        return;
      }
      try {
        res.writeHead(f.status, out);
        res.flushHeaders();
      } catch {
        abort(f.id, p, () => res.destroy());
      }
      return;
    }
    if (f.t === "chunk") {
      if (!p.started) return;
      // Bound the DECODED size for both encodings before decoding anything big (a held error body takes the same guard).
      const utf8 = f.enc === "utf8";
      if (f.data.length > (utf8 ? LINK_RELAY_CHUNK_BYTES : Math.ceil((LINK_RELAY_CHUNK_BYTES * 4) / 3) + 4)) return tooBigChunk(f.id, p, hostId);
      const buf = utf8 ? Buffer.from(f.data, "utf8") : Buffer.from(f.data, "base64");
      if (buf.length > LINK_RELAY_CHUNK_BYTES) return tooBigChunk(f.id, p, hostId);
      if (p.held) {
        p.held.size += buf.length;
        if (p.held.size > COLLECT_MAX_BYTES) return abort(f.id, p, () => envelope(res, 502, "engine_error", "worker answer too large to reshape", true));
        p.held.chunks.push(buf);
        return;
      }
      if (p.err) {
        // Held, not written to the client: nothing queues there, so no pause/resume credit is owed; the body past ERR_BODY_MAX is dropped.
        p.err.size += buf.length;
        if (p.err.size <= ERR_BODY_MAX) p.err.chunks.push(buf);
        return;
      }
      return writeToClient(f.id, p, hostId, buf);
    }
    return onEndOrErr(f, p);
  }

  /** Queue bytes on the client's response: hard caps, host cap, pause/resume and the stall timer. Every client write goes through here. */
  function writeToClient(id: string, p: Pending, hostId: string, buf: Buffer): void {
    const f = { id };
    const res = p.res;
    {
      if (res.writableLength + buf.length > RELAY_HARD_BUFFERED) {
        log(`hubd: relay ${f.id} to ${hostId}: client too slow (${res.writableLength} bytes queued); cutting it off`);
        return abort(f.id, p, () => res.destroy());
      }
      // Host cap: cut the request holding the LARGEST buffer (the hog), not whichever chunk happened to cross the cap.
      for (;;) {
        let hostBuffered = buf.length;
        let big: [string, Pending] | undefined;
        for (const [qid, q] of pending) {
          if (q.hostId !== hostId) continue;
          hostBuffered += q.res.writableLength;
          if (!big || q.res.writableLength > big[1].res.writableLength) big = [qid, q];
        }
        if (hostBuffered <= hostCap || !big) break;
        log(`hubd: relay ${big[0]} to ${hostId}: host buffer cap exceeded; cutting off the largest (${big[1].res.writableLength} bytes queued)`);
        abort(big[0], big[1], () => big![1].res.destroy());
        if (big[0] === f.id) return;
      }
      if (!res.write(buf)) {
        armStall(f.id, p, hostId);
        if (!p.paused && res.writableLength > LINK_RELAY_PAUSE_HIGH) {
          p.paused = true; // one pause per paused state
          o.link.sendToHost(hostId, { t: "pause", id: f.id });
        }
        if (!p.drainWatch) {
          p.drainWatch = true;
          res.once("drain", () => {
            p.drainWatch = false;
            clearTimeout(p.stallTimer);
            p.stallTimer = undefined;
            resumePaused(f.id, p, hostId); // drain: the queue is empty (node flushes its buffered chunks in one batch, so there is no earlier reliable point)
          });
        }
      }
    }
  }

  /** A held worker error answer, sent as the v1 envelope; an over-size or unreadable body keeps only its status. */
  function answerWorkerError(res: ServerResponse, err: { status: number; headers: Record<string, string>; chunks: Buffer[]; size: number }): void {
    let parsed: unknown;
    if (err.size <= ERR_BODY_MAX) {
      try {
        parsed = JSON.parse(Buffer.concat(err.chunks).toString("utf8"));
      } catch {
        parsed = undefined;
      }
    }
    relayWorkerError(res, err.status, parsed, err.headers);
  }

  /** A held 2xx answer, parsed, reshaped to the v1 body and sent. An unreadable body is a 502, never passed through in the wrong shape. */
  function answerReshaped(res: ServerResponse, held: { status: number; headers: Record<string, string>; chunks: Buffer[] }, fn: (body: unknown) => unknown): void {
    let out: string;
    try {
      out = JSON.stringify(fn(JSON.parse(Buffer.concat(held.chunks).toString("utf8"))));
    } catch {
      return envelope(res, 502, "engine_error", "worker answered a body the hub could not read", true);
    }
    res.writeHead(held.status, { ...held.headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(out) });
    res.end(out);
  }

  function onEndOrErr(f: Extract<LinkFrame, { t: "end" | "rerr" }>, p: Pending): void {
    const res = p.res;
    if (f.t === "end") {
      finish(f.id, p);
      if (!p.started) return envelope(res, 502, "engine_error", "worker ended the request without a response", true);
      if (p.err) return answerWorkerError(res, p.err);
      if (p.held) return answerReshaped(res, p.held, p.reshape!);
      return void res.end();
    }
    // rerr
    finish(f.id, p);
    if (p.err || p.held) return envelope(res, 502, "engine_error", `worker failed the request: ${f.code}`, true);
    if (!p.started) return envelope(res, 502, "engine_error", `worker failed the request: ${f.code}${f.message ? `: ${f.message.slice(0, 200)}` : ""}`, true, { code: f.code.slice(0, 40) });
    res.destroy();
  }

  /** One `resume` per paused state. */
  function resumePaused(id: string, p: Pending, hostId: string): void {
    if (!p.paused || p.done) return;
    p.paused = false;
    if (o.link.epoch(hostId) === p.epoch) o.link.sendToHost(hostId, { t: "resume", id });
  }

  /** No-progress timer: fires only if the client's socket moved no bytes over a whole window (slow-but-advancing readers survive). */
  function armStall(id: string, p: Pending, hostId: string): void {
    if (p.stallTimer) return;
    p.stallMark = p.res.socket?.bytesWritten ?? 0;
    p.stallTimer = setTimeout(function check() {
      p.stallTimer = undefined;
      if (p.done) return;
      const now = p.res.socket?.bytesWritten ?? 0;
      if (now > (p.stallMark ?? 0)) return armStall(id, p, hostId); // still draining
      log(`hubd: relay ${id} to ${hostId}: client not draining for ${stallMs}ms; cutting it off`);
      abort(id, p, () => p.res.destroy());
    }, stallMs);
    p.stallTimer.unref();
  }

  function tooBigChunk(id: string, p: Pending, hostId: string): void {
    log(`hubd: relay ${id} to ${hostId}: oversized chunk; failing the request`);
    abort(id, p, () => envelope(p.res, 502, "engine_error", "worker sent an oversized chunk", true));
  }

  /** `dead`: the link was dropped for missing its heartbeats (pongs). A request still waiting for its head then times out (504 machine_timeout); a clean close stays 503. */
  function onDown(hostId: string, epoch: number, dead = false): void {
    for (const up of [...ups.values()]) {
      if (up.hostId !== hostId || up.epoch !== epoch) continue;
      failSubs(up, dead ? 504 : 503, dead ? "machine_timeout" : "engine_error", dead ? `host ${hostId} stopped answering (missed heartbeats)` : `the link to host ${hostId} dropped`);
    }
    for (const [id, c] of [...collectors]) {
      if (c.hostId !== hostId || c.epoch !== epoch) continue;
      c.settle({ ok: false, code: dead ? "machine_timeout" : "offline", message: `the link to host ${hostId} dropped` });
    }
    for (const [id, p] of [...pending]) {
      if (p.hostId !== hostId || p.epoch !== epoch) continue;
      finish(id, p);
      if (dead && !p.started) envelope(p.res, 504, "machine_timeout", `host ${hostId} stopped answering (missed heartbeats)`, true, { presence: o.link.presence(hostId), host: hostId });
      else envelope(p.res, 503, "engine_error", `the link to host ${hostId} dropped while the request was in flight`, true, { presence: o.link.presence(hostId), host: hostId });
    }
  }

  // ---- thread streams: one upstream per live thread, a resume ring, N subscribers
  /**
   * A GET /v1/threads/:id/stream. The first subscriber opens the upstream over the link (with its cursor, if it has one); later ones share it.
   * Attach decides, synchronously (so no frame can slip between replay and live):
   *  - cursor inside the ring: replay exactly the frames after it, then live;
   *  - no cursor or a cursor outside the ring: resync. If the ring starts with the machine's snapshot, that snapshot and the frames after it
   *    are the resync (replayed); otherwise the upstream is re-opened WITHOUT a cursor, so the machine sends a fresh snapshot (wolfd's own resync).
   *    Subscribers already attached receive that snapshot too; it is a baseline, not a duplicate.
   * Each subscriber also remembers its newest sent cursor and never gets an older frame again.
   */
  function attachThread(req: IncomingMessage, res: ServerResponse, hostId: string, epoch: number, wolf: string, path: string): void {
    req.resume();
    const u = new URL(path, "http://hub");
    const from = u.searchParams.get("from");
    u.searchParams.delete("from");
    const lastId = req.headers["last-event-id"];
    const cursor = (Array.isArray(lastId) ? lastId[0] : lastId) || from || undefined;
    const upPath = u.pathname + u.search;
    const key = `${hostId}\n${wolf}\n${upPath}`;
    const sub: Sub = { res, lastWrite: Date.now(), headSent: false, closed: false, backlogBytes: 0, backlogCap: 0, bigMax: 0 };
    let up = ups.get(key);
    const replay: string[] = [];
    if (!up) {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        const l = k.toLowerCase();
        if (DROP_REQ.has(l) || l === "last-event-id" || v === undefined) continue;
        headers[l] = Array.isArray(v) ? v.join(", ") : v;
      }
      up = { key, id: "", hostId, epoch, wolf, path: upPath, reqHeaders: headers, startCursor: cursor, subs: new Set(), ring: createThreadRing(settings.ringFrames), started: false, done: false };
      ups.set(key, up);
      bump(hostId, 1);
      if (!sendUpstream(up, cursor)) return void failSubsOne(up, sub);
    } else {
      clearTimeout(up.idleTimer);
      up.idleTimer = undefined;
      if (up.ring.size() === 0) {
        if (cursor !== undefined && cursor !== up.startCursor) reopen(up);
        else if (cursor !== undefined) sub.last = parseCursor(cursor), (sub.lastCursor = cursor);
      } else {
        const r = up.ring.since(cursor);
        if (r.kind === "replay") for (const f of r.frames) replay.push(f.raw), (sub.last = { boot: f.boot, seq: f.seq }), (sub.lastCursor = f.cursor);
        else if (up.ring.startsWithSnapshot()) for (const f of up.ring.all()) replay.push(f.raw), (sub.last = { boot: f.boot, seq: f.seq }), (sub.lastCursor = f.cursor);
        else reopen(up);
        if (r.kind === "replay" && !replay.length) sub.last = parseCursor(cursor), (sub.lastCursor = cursor);
      }
    }
    if (up.startCursor !== undefined && !sub.last && up.id && !up.started) sub.last = parseCursor(up.startCursor), (sub.lastCursor = up.startCursor);
    const target = up;
    res.once("close", () => dropSub(target, sub));
    target.subs.add(sub);
    if (target.started && target.sse) {
      sendHead(target, sub);
      replaySub(target, sub, replay.map((raw) => `${raw}\n\n`));
    }
  }

  function sendUpstream(up: Upstream, cursor: string | undefined): boolean {
    up.id = `h-${++n}`;
    upById.set(up.id, up);
    const headers = { ...up.reqHeaders, ...(cursor ? { "last-event-id": cursor } : {}) };
    clearTimeout(up.headTimer);
    up.headTimer = setTimeout(() => {
      log(`hubd: relay ${up.id} to ${up.hostId}: no thread stream head in ${headTimeoutMs}ms; cancelling`);
      failSubs(up, 504, "machine_timeout", `wolf ${up.wolf.slice(0, 64)} did not answer in time`, true);
    }, headTimeoutMs);
    up.headTimer.unref();
    return o.link.sendToHost(up.hostId, { t: "req", id: up.id, method: "GET", path: up.path, headers, wolf: up.wolf });
  }

  /** Re-open the upstream without a cursor: the machine answers with a fresh snapshot. The ring restarts from it. */
  function reopen(up: Upstream): void {
    upById.delete(up.id);
    if (o.link.epoch(up.hostId) === up.epoch) o.link.sendToHost(up.hostId, { t: "cancel", id: up.id });
    up.ring.clear();
    up.started = false;
    up.sse = undefined;
    up.err = undefined;
    up.startCursor = undefined;
    if (!sendUpstream(up, undefined)) failSubs(up, 503, "engine_error", `host ${up.hostId} is ${o.link.presence(up.hostId)}`, true);
  }

  function failSubsOne(up: Upstream, sub: Sub): void {
    up.subs.add(sub);
    failSubs(up, 503, "engine_error", `host ${up.hostId} is ${o.link.presence(up.hostId)}`, true);
  }

  /** Stop the upstream and tell every subscriber: before its head a status envelope, after it an SSE error frame then close. */
  function failSubs(up: Upstream, status: number, code: V1ErrorCode, message: string, cancel = false): void {
    const subs = [...up.subs];
    closeUp(up, cancel);
    for (const sub of subs) {
      if (sub.closed) continue;
      if (!sub.headSent) {
        closeSub(sub);
        envelope(sub.res, status, code, message, true, { presence: o.link.presence(up.hostId), host: up.hostId });
      } else {
        closeSub(sub);
        sub.res.end(`data: ${JSON.stringify({ type: "error", code, message })}\n\n`);
      }
    }
  }

  function closeUp(up: Upstream, cancel: boolean): void {
    if (up.done) return;
    up.done = true;
    clearTimeout(up.headTimer);
    clearTimeout(up.idleTimer);
    if (ups.get(up.key) === up) ups.delete(up.key);
    upById.delete(up.id);
    bump(up.hostId, -1);
    if (cancel && o.link.epoch(up.hostId) === up.epoch) o.link.sendToHost(up.hostId, { t: "cancel", id: up.id });
  }

  function closeSub(sub: Sub): void {
    sub.closed = true;
    clearTimeout(sub.pingTimer);
    clearTimeout(sub.stallTimer);
  }

  /** A subscriber went away (client closed, stalled): only it is removed. The last one leaving starts the idle close of the upstream. */
  function dropSub(up: Upstream, sub: Sub, destroy = false): void {
    if (sub.closed && !destroy) return;
    closeSub(sub);
    up.subs.delete(sub);
    if (destroy) sub.res.destroy();
    if (up.subs.size === 0 && !up.done && !up.idleTimer) {
      up.idleTimer = setTimeout(() => closeUp(up, true), settings.idleCloseMs);
      up.idleTimer.unref();
    }
  }

  function sendHead(up: Upstream, sub: Sub): void {
    if (sub.headSent || sub.closed) return;
    sub.headSent = true;
    try {
      sub.res.writeHead(200, { ...up.headers, "Content-Type": "text/event-stream" });
      sub.res.flushHeaders();
    } catch {
      return dropSub(up, sub, true);
    }
    schedulePing(up, sub);
  }

  /** One write per subscriber: stalled (too many bytes queued, or no drain within stallMs) means this subscriber alone is destroyed; it resumes by cursor. */
  function writeSub(up: Upstream, sub: Sub, text: string): void {
    if (sub.closed) return;
    const res = sub.res;
    if (sub.backlog?.length) {
      // A replay is still draining: later frames queue behind it (order), bounded by the replay size plus stallBytes.
      sub.backlog.push(text);
      sub.backlogBytes += text.length;
      if (sub.backlogBytes > sub.backlogCap) {
        log(`hubd: relay ${up.id} to ${up.hostId}: thread client too far behind its replay; closing it`);
        dropSub(up, sub, true);
      }
      return;
    }
    sub.lastWrite = Date.now();
    // Judge the backlog the client already had BEFORE this frame: one large frame (a long thread's snapshot) must not trip the rule by itself.
    // A reader that never drains it is still cut by the no-progress timer (armStallSub).
    const queuedBefore = res.writableLength;
    if (queuedBefore > settings.stallBytes + sub.bigMax) {
      log(`hubd: relay ${up.id} to ${up.hostId}: thread client stalled (${queuedBefore} bytes queued); closing it`);
      return dropSub(up, sub, true);
    }
    noteBig(sub, text);
    const ok = res.write(text);
    if (!ok) armStallSub(up, sub);
  }

  /**
   * A frame larger than stallBytes (a long thread's snapshot) is not a stall by itself: the frames right behind it find it still queued.
   * The largest such frame since the last drain is allowed on top of stallBytes, so repeated big frames to a client that does not drain are
   * cut by size. Bounded: a block is at most SSE_BLOCK_MAX plus one link chunk (upChunk rejects an unfinished block over SSE_BLOCK_MAX; no other frame cap).
   * Assumes write() of a big frame returns false (stallBytes > the socket highWaterMark), so "drain" fires and resets it.
   * A slow client that never fully drains keeps bigMax high; that is bounded and armStallSub still cuts it. writeSub and pumpSub both call it.
   */
  function noteBig(sub: Sub, text: string): void {
    const bytes = Buffer.byteLength(text);
    if (bytes <= settings.stallBytes) return;
    if (!sub.bigMax) sub.res.once("drain", () => (sub.bigMax = 0));
    sub.bigMax = Math.max(sub.bigMax, bytes);
  }

  function armStallSub(up: Upstream, sub: Sub): void {
    if (sub.stallTimer) return;
    const res = sub.res;
    sub.stallTimer = setTimeout(() => {
      sub.stallTimer = undefined;
      if (sub.closed || !res.writableNeedDrain) return;
      log(`hubd: relay ${up.id} to ${up.hostId}: thread client not draining for ${stallMs}ms; closing it`);
      dropSub(up, sub, true);
    }, stallMs);
    sub.stallTimer.unref();
    res.once("drain", () => {
      clearTimeout(sub.stallTimer);
      sub.stallTimer = undefined;
    });
  }

  /** Replay frames go out as the client drains (never more than stallBytes queued), so a long replay is not mistaken for a stall. */
  function replaySub(up: Upstream, sub: Sub, texts: string[]): void {
    if (!texts.length) return;
    sub.backlog = texts.slice();
    sub.backlogBytes = texts.reduce((a, t) => a + t.length, 0);
    sub.backlogCap = sub.backlogBytes + settings.stallBytes;
    pumpSub(up, sub);
  }

  function pumpSub(up: Upstream, sub: Sub): void {
    if (sub.closed || !sub.backlog) return;
    const res = sub.res;
    sub.lastWrite = Date.now();
    while (sub.backlog.length && res.writableLength <= settings.stallBytes) {
      const t = sub.backlog.shift()!;
      sub.backlogBytes -= t.length;
      noteBig(sub, t);
      if (!res.write(t)) armStallSub(up, sub);
    }
    if (sub.backlog.length) res.once("drain", () => pumpSub(up, sub));
  }

  /** Ping an idle stream every pingMs (measured from its last write): an id-only frame carrying its latest cursor, a comment before any cursor. */
  function schedulePing(up: Upstream, sub: Sub): void {
    const wait = Math.max(1, sub.lastWrite + settings.pingMs - Date.now());
    sub.pingTimer = setTimeout(() => {
      if (sub.closed) return;
      if (Date.now() - sub.lastWrite >= settings.pingMs) writeSub(up, sub, sub.lastCursor ? `id: ${sub.lastCursor}\n\n` : ": ping\n\n");
      if (!sub.closed) schedulePing(up, sub);
    }, wait);
    sub.pingTimer.unref();
  }

  function onUpstreamFrame(up: Upstream, hostId: string, epoch: number, f: Extract<LinkFrame, { t: "res" | "chunk" | "end" | "rerr" }>): void {
    if (up.hostId !== hostId || up.epoch !== epoch || up.done) return;
    if (f.t === "res") {
      if (up.started) return;
      up.started = true;
      clearTimeout(up.headTimer);
      const ct = Object.entries(f.headers).find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
      if (f.status === 200 && /text\/event-stream/i.test(ct)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(f.headers)) if (!DROP_RES(k.toLowerCase()) && k.toLowerCase() !== PROTOCOL_VERSION_HEADER.toLowerCase()) out[k] = v;
        up.headers = out;
        up.sse = { buf: "", decoder: new StringDecoder("utf8") };
        for (const sub of [...up.subs]) sendHead(up, sub);
      } else up.err = { status: f.status, type: ct || "application/json", chunks: [], size: 0 };
      return;
    }
    if (f.t === "chunk") {
      if (!up.started) return;
      const utf8 = f.enc === "utf8";
      if (f.data.length > (utf8 ? LINK_RELAY_CHUNK_BYTES : Math.ceil((LINK_RELAY_CHUNK_BYTES * 4) / 3) + 4)) return rejectUpstream(up, "oversized chunk");
      const buf = utf8 ? Buffer.from(f.data, "utf8") : Buffer.from(f.data, "base64");
      if (buf.length > LINK_RELAY_CHUNK_BYTES) return rejectUpstream(up, "oversized chunk");
      if (up.err) {
        up.err.size += buf.length;
        if (up.err.size <= ERR_BODY_MAX) up.err.chunks.push(buf);
        return;
      }
      return upChunk(up, buf);
    }
    if (f.t === "rerr") return failSubs(up, 502, "engine_error", `worker failed the request: ${f.code}${f.message ? `: ${f.message.slice(0, 200)}` : ""}`);
    // end
    if (up.err) {
      // An error body past the cap would be cut into invalid JSON: answer a plain 502 instead.
      if (up.err.size > ERR_BODY_MAX) return failSubs(up, 502, "engine_error", `worker answered ${up.err.status} with an error body over ${ERR_BODY_MAX} bytes`);
      const errBody = Buffer.concat(up.err.chunks);
      const { status } = up.err;
      const subs = [...up.subs];
      closeUp(up, false);
      let parsed: unknown;
      try {
        parsed = JSON.parse(errBody.toString("utf8"));
      } catch {
        parsed = undefined;
      }
      for (const sub of subs) {
        closeSub(sub);
        if (sub.headSent) sub.res.destroy();
        else relayWorkerError(sub.res, status, parsed);
      }
      return;
    }
    if (!up.started) return failSubs(up, 502, "engine_error", "worker ended the request without a response");
    // The machine closed a healthy stream: end the clients cleanly; each reconnects with its cursor.
    const subs = [...up.subs];
    closeUp(up, false);
    for (const sub of subs) {
      closeSub(sub);
      sub.res.end();
    }
  }

  function rejectUpstream(up: Upstream, why: string): void {
    log(`hubd: relay ${up.id} to ${up.hostId}: ${why}; ending the stream`);
    failSubs(up, 502, "engine_error", `worker sent an invalid thread stream: ${why}`, true);
  }

  /**
   * Split the machine's SSE text into blocks, parse each with the protocol parser, keep it in the ring and fan it out.
   * A malformed block (bad cursor, no type, not JSON) or an unfinished block over SSE_BLOCK_MAX ends the stream and cancels it on the machine.
   * Comment-only blocks (`: ka`) pass through untouched and are not kept.
   */
  function upChunk(up: Upstream, buf: Buffer): void {
    const sse = up.sse!;
    sse.buf += sse.decoder.write(buf);
    for (;;) {
      const m = /\r?\n\r?\n/.exec(sse.buf);
      if (!m) break;
      const block = sse.buf.slice(0, m.index);
      sse.buf = sse.buf.slice(m.index + m[0].length);
      if (block.split(/\r?\n/).every((l) => l === "" || l.startsWith(":"))) {
        for (const sub of [...up.subs]) writeSub(up, sub, `${block}\n\n`);
        continue;
      }
      const parsed = parseThreadFrame(block);
      if (!parsed.ok) return rejectUpstream(up, `malformed thread frame (${parsed.reason})`);
      if (parsed.frame.kind !== "done" && o.onThreadEvent) {
        const d = (parsed.frame as { data?: { type?: unknown; threadId?: unknown } }).data;
        if (d && typeof d.type === "string" && typeof d.threadId === "string") { try { o.onThreadEvent(up.wolf, d.threadId, d.type); } catch { /* observer only */ } }
      }
      fanOut(up, parsed.frame, block);
      if (up.done) return;
    }
    if (sse.buf.length > SSE_BLOCK_MAX) rejectUpstream(up, "unfinished block too large");
  }

  function fanOut(up: Upstream, frame: LinkThreadFrame, raw: string): void {
    const text = `${raw}\n\n`;
    if (frame.kind === "done") {
      const subs = [...up.subs];
      closeUp(up, false);
      for (const sub of subs) {
        writeSub(up, sub, text);
        closeSub(sub);
        sub.res.end();
      }
      return;
    }
    const c = parseCursor(frame.cursor)!;
    up.ring.push({ cursor: frame.cursor!, kind: frame.kind, raw });
    for (const sub of [...up.subs]) {
      if (frame.kind !== "snapshot" && sub.last && sub.last.boot === c.boot && c.seq <= sub.last.seq) continue;
      sub.last = c;
      sub.lastCursor = frame.cursor;
      writeSub(up, sub, text);
    }
  }

  // ---- hub-made buffered requests (cross-wolf list)
  function onCollectFrame(hostId: string, epoch: number, f: Extract<LinkFrame, { t: "res" | "chunk" | "end" | "rerr" }>): void {
    const c = collectors.get(f.id);
    if (!c || c.hostId !== hostId || c.epoch !== epoch) return;
    if (f.t === "res") {
      c.status = f.status;
      // The head arrived: the same limit now bounds the body, so a wolf that stalls mid-answer cannot hold a read (or a fan-out slot) open.
      clearTimeout(c.timer);
      c.timer = setTimeout(() => {
        if (o.link.epoch(hostId) === epoch) o.link.sendToHost(hostId, { t: "cancel", id: f.id });
        c.settle({ ok: false, code: "machine_timeout", message: "answer stalled mid-body" });
      }, headTimeoutMs);
      c.timer.unref();
      return;
    }
    if (f.t === "chunk") {
      const buf = f.enc === "utf8" ? Buffer.from(f.data, "utf8") : Buffer.from(f.data, "base64");
      c.size += buf.length;
      if (c.size > COLLECT_MAX_BYTES) {
        o.link.sendToHost(hostId, { t: "cancel", id: f.id });
        return c.settle({ ok: false, code: "error", message: "answer too large" });
      }
      c.chunks.push(buf);
      return;
    }
    if (f.t === "end") return c.settle(c.status === undefined ? { ok: false, code: "error", message: "ended without a response" } : { ok: true, status: c.status, body: Buffer.concat(c.chunks) });
    c.settle({ ok: false, code: "error", message: `failed: ${f.code}` });
  }

  function call(hostId: string, wolf: string, path: string): Promise<CollectResult> {
    const epoch = o.link.epoch(hostId);
    if (epoch === undefined || o.link.presence(hostId) !== "online") return Promise.resolve({ ok: false, code: "offline", message: `host ${hostId} is ${o.link.presence(hostId)}` });
    return new Promise((resolve) => {
      const id = `h-${++n}`;
      const c: Collector = {
        hostId,
        epoch,
        chunks: [],
        size: 0,
        settle: (r) => {
          if (!collectors.delete(id)) return;
          clearTimeout(c.timer);
          bump(hostId, -1);
          resolve(r);
        },
      };
      collectors.set(id, c);
      bump(hostId, 1);
      c.timer = setTimeout(() => {
        if (o.link.epoch(hostId) === epoch) o.link.sendToHost(hostId, { t: "cancel", id });
        c.settle({ ok: false, code: "machine_timeout", message: `wolf ${wolf} did not answer in time` });
      }, headTimeoutMs);
      c.timer.unref();
      if (!o.link.sendToHost(hostId, { t: "req", id, method: "GET", path, headers: { accept: "application/json" }, wolf })) c.settle({ ok: false, code: "offline", message: `host ${hostId} is ${o.link.presence(hostId)}` });
    });
  }

  async function listThreads(res: ServerResponse, search: URLSearchParams): Promise<void> {
    const wolves = (o.registry.list("wolves") as Array<{ name: string; host?: string; status?: string }>).filter((w) => w.status !== "retired");
    const unavailable: ThreadListEntry[] = [];
    const qs = new URLSearchParams(search);
    qs.delete("wolf");
    const query = qs.toString();
    const todo: Array<{ name: string; host: string }> = [];
    for (const w of wolves) {
      const presence = w.host ? o.link.presence(w.host) : "offline";
      if (!w.host || presence !== "online") unavailable.push({ wolf: w.name, presence: presence === "asleep" ? "asleep" : "offline" });
      else todo.push({ name: w.name, host: w.host });
    }
    const answers: unknown[][] = todo.map(() => []); // per wolf, merged in registry order whatever the arrival order
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const at = next++;
        const w = todo[at]!;
        // workerd's proxy routes /v1/threads by ?wolf= (proxy.ts wolfForRoute) and answers 404 "unknown wolf" without it.
        const r = await call(w.host, w.name, `/v1/threads?${query ? `${query}&` : ""}wolf=${encodeURIComponent(w.name)}`);
        if (!r.ok) {
          unavailable.push(r.code === "offline" ? { wolf: w.name, presence: "offline" } : { wolf: w.name, presence: "online", error: r.message.slice(0, 200) });
          continue;
        }
        try {
          // A wolf answers the v1 page {items,next}; an older wolfd still answers {threads} (until every machine runs dbGLqeS step 3).
          const body = JSON.parse(r.body.toString("utf8")) as { items?: unknown; threads?: unknown };
          const list = Array.isArray(body.items) ? body.items : body.threads;
          if (r.status !== 200 || !Array.isArray(list)) throw new Error(`status ${r.status}`);
          answers[at] = list;
        } catch (e) {
          unavailable.push({ wolf: w.name, presence: "online", error: `bad list answer: ${(e as Error).message}`.slice(0, 200) });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(FANOUT_CONCURRENCY, todo.length) }, worker));
    unavailable.sort((a, b) => a.wolf.localeCompare(b.wolf));
    const body = JSON.stringify({ items: answers.flat(), next: null }); // a v1 page; the wolves it could not ask ride in the header
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), ...(unavailable.length ? { "X-Wolfpack-Unavailable": encodeUnavailable(unavailable) } : {}) });
    res.end(body);
  }

  async function readWolves(paths: (wolf: string) => string[], opts: { deadlineMs?: number } = {}): Promise<{ answers: Map<string, unknown[]>; unavailable: string[]; wolves: string[] }> {
    const wolves = (o.registry.list("wolves") as Array<{ name: string; host?: string; status?: string }>).filter((w) => w.status !== "retired");
    const unavailable: string[] = [];
    const answers = new Map<string, unknown[]>();
    const todo: Array<{ name: string; host: string }> = [];
    for (const w of wolves) {
      if (!w.host || o.link.presence(w.host) !== "online") unavailable.push(w.name);
      else todo.push({ name: w.name, host: w.host });
    }
    let next = 0;
    let over = false;
    const worker = async () => {
      while (next < todo.length && !over) {
        const w = todo[next++]!;
        // A wolf's reads run in parallel (cards and threads): one wolf costs one round trip, not two.
        const rs = await Promise.all(paths(w.name).map((path) => call(w.host, w.name, path)));
        try {
          const bodies = rs.map((r) => {
            if (!r.ok || r.status !== 200) throw new Error("no answer");
            return JSON.parse(r.body.toString("utf8")) as unknown;
          });
          if (!over) answers.set(w.name, bodies);
        } catch {
          if (!over) unavailable.push(w.name);
        }
      }
    };
    // Route-level deadline: whatever has not answered by then is unavailable (the caller serves it from its last good answer). Reads still in
    // flight finish or time out on their own timers and are dropped.
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, opts.deadlineMs ?? 5_000); timer.unref(); });
    await Promise.race([Promise.all(Array.from({ length: Math.min(FANOUT_CONCURRENCY, todo.length) }, worker)), deadline]);
    clearTimeout(timer);
    over = true;
    for (const w of todo) if (!answers.has(w.name) && !unavailable.includes(w.name)) unavailable.push(w.name);
    return { answers, unavailable, wolves: wolves.map((w) => w.name) };
  }

  return { handle, handleThread, listThreads, readWolves, onFrame, onDown, inflight: () => pending.size + collectors.size + upById.size };
}
