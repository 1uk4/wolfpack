/** Shared relay state: constants, the shapes of in-flight work and the context every module receives. */
import type { ServerResponse } from "node:http";
import { StringDecoder } from "node:string_decoder";
import {
  THREAD_RELAY_DEFAULTS,
  type ThreadRelaySettings,
  LINK_RELAY_HARD_SLACK,
  LINK_RELAY_HOST_BUFFERED,
  LINK_RELAY_PAUSE_HIGH,
} from "@wolfpack/protocol";
import { createThreadRing } from "./thread-ring.js";
import { envelope } from "./errors.js";
import type { Link } from "../registry/link.js";
import type { Registry } from "../registry/registry.js";

/**
 * Flow control: above PAUSE_HIGH queued on a client's response the hub sends `pause` (once per paused state); when the response drains
 * it sends `resume`. A worker that ignores pause is cut off at the hard caps: PAUSE_HIGH + HARD_SLACK per request, LINK_RELAY_HOST_BUFFERED summed per host.
 * The no-progress timer cuts a response only when its socket stops moving bytes for DRAIN_STALL_MS; a slow but advancing reader is never cut.
 */
export const RELAY_HARD_BUFFERED = LINK_RELAY_PAUSE_HIGH + LINK_RELAY_HARD_SLACK;
export const RELAY_MAX_BUFFERED_HOST = LINK_RELAY_HOST_BUFFERED;
/** Max chars of one unfinished SSE block the thread path buffers before it rejects the machine's stream. */
export const SSE_BLOCK_MAX = 1024 * 1024;
/** Cross-wolf list: concurrent per-wolf requests, and the largest per-wolf answer the hub collects. */
export const FANOUT_CONCURRENCY = 8;
export const COLLECT_MAX_BYTES = 4 * 1024 * 1024;
/** A streamed upload holds the client's body while this many bytes sit unflushed on the machine's socket, and restarts below the low mark. */
export const UPLOAD_HIGH = 1024 * 1024;
export const UPLOAD_LOW = 256 * 1024;
/** A machine's error body (before an event stream's head) is relayed whole up to this size; over it the client gets 502. */
export const ERR_BODY_MAX = 64 * 1024;

export interface Pending {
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

export const UPLOAD_PATH = /^\/v1\/threads\/[^/?#]+\/attachments\/?(\?.*)?$/;

/** One client stream on a shared thread upstream. `last` is the newest frame it was sent; frames at or before it (same boot) are never sent again. */
export interface Sub {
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
export interface Upstream {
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
export type CollectResult = { ok: true; status: number; body: Buffer } | { ok: false; code: "machine_timeout" | "offline" | "error"; message: string };
export interface Collector {
  hostId: string;
  epoch: number;
  status?: number;
  chunks: Buffer[];
  size: number;
  timer?: NodeJS.Timeout;
  settle: (r: CollectResult) => void;
}

/** The state every relay module shares: one set of maps and counters per relay, built by createCtx and passed to each createX(ctx). */
export interface RelayCtx {
  o: RelayOptions;
  settings: ThreadRelaySettings;
  stallMs: number;
  headTimeoutMs: number;
  hostCap: number;
  log: (m: string) => void;
  pending: Map<string, Pending>;
  ups: Map<string, Upstream>;
  upById: Map<string, Upstream>;
  perHost: Map<string, number>;
  collectors: Map<string, Collector>;
  /** Streamed uploads in progress. */
  uploads: number;
  /** The next request id is `h-<n>`. */
  nextId(): number;
  bump(host: string, d: number): void;
}

export interface RelayOptions {
  link: Link;
  registry: Registry;
  bodyTimeoutMs?: number;
  /** Thread relay settings over THREAD_RELAY_DEFAULTS (hub option `threadRelay`); `headTimeoutMs` set here overrides the link's. */
  thread?: Partial<ThreadRelaySettings>;
  /** Called for each thread stream event the relay parses (a console is watching): `type` and the thread id of the frame. Must not throw. */
  onThreadEvent?: (wolf: string, threadId: string, type: string) => void;
  /** @internal TEST-ONLY */
  stallMs?: number;
  /** @internal TEST-ONLY: per-host cap override */
  hostBuffered?: number;
  log?: (m: string) => void;
}

export function createCtx(o: RelayOptions): RelayCtx {
  const settings: ThreadRelaySettings = { ...THREAD_RELAY_DEFAULTS, ...o.thread };
  const perHost = new Map<string, number>();
  let n = 0;
  return {
    o,
    settings,
    stallMs: o.stallMs ?? settings.stallMs,
    headTimeoutMs: o.thread?.headTimeoutMs ?? o.link.relayHeadTimeoutMs,
    hostCap: o.hostBuffered ?? RELAY_MAX_BUFFERED_HOST,
    log: o.log ?? ((m: string) => console.log(m)),
    pending: new Map(),
    ups: new Map(),
    upById: new Map(),
    perHost,
    collectors: new Map(),
    uploads: 0,
    nextId: () => ++n,
    bump: (host, d) => void perHost.set(host, Math.max(0, (perHost.get(host) ?? 0) + d)),
  };
}
