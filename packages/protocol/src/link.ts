/**
 * Hub <-> workerd link frames (one WebSocket per host, GET /v1/link). JSON text frames discriminated on `t`.
 * LINK_PROTOCOL_VERSION is separate from the HTTP PROTOCOL_VERSION; a MAJOR mismatch is rejected (error frame `version_mismatch` with `details.supported`, then close 4001).
 * Relay frames (req/res/chunk/end/cancel/rerr) tunnel the console's /v1 HTTP requests (SSE included) from the hub to a worker's local
 * /v1 handler. Only the hub opens requests (ids `h-<n>`); a worker answers with res (head), chunk* (body, base64) and end, or rerr.
 * `cancel` (hub -> worker) aborts a request whose HTTP client went away; `pause` / `resume` (hub -> worker, additive) are per-request flow control
 * (see LINK_RELAY_PAUSE_HIGH); a peer that does not know them ignores the frames. Additive over the v1 frames: `req.body` and `chunk.enc`
 * are optional, so a peer that never sends them is unchanged. A worker that does not know the relay ignores these frames.
 * Live load (additive, LINK_PROTOCOL_VERSION unchanged): a hello with `liveLoad` and a welcome with `liveLoad` mean `load` frames (worker -> hub)
 * are accepted; the hub tells the worker `watch` {on} (hub -> worker) while someone watches. Peers without the flag never send or get these frames.
 * Request ids are prefixed by the side that opened them: `h-` (hub) or `w-` (worker; reserved, not used yet).
 */
import { z } from "zod";
import { CommandKindSchema, LinkCmdResultSchema, LinkCmdSchema } from "./schema/cards/command.js";
import { INVENTORY_MAX_ENTRIES, InventoryEntrySchema, MachineLoadSchema } from "./schema/pack/inventory.js";
import { LinkLoadHistorySchema } from "./schema/pack/load-history.js";
import { PRESENCE_MAX_WOLVES } from "./schema/activity/presence-limits.js";
import { PresenceWolfReportSchema } from "./schema/activity/presence.js";
import { ReportedInstanceSchema } from "./registry.js";
import { ATTACHMENT_MAX_BYTES } from "./schema/thread/attachments.js";

/**
 * THE link protocol version, defined only here (hub and workerd import it; never restate the number).
 * Rule: it is a single integer MAJOR. Bump it only for a change an older peer cannot ignore (a frame it must understand, a changed
 * meaning). Additive frames and optional fields never bump it. `linkCompatible` accepts a `hello.v` equal to it; any other value is
 * refused with `version_mismatch` carrying `details.supported`.
 */
export const LINK_PROTOCOL_VERSION = 1;
export const LINK_PATH = "/v1/link";
/** Max frame size once the hello is accepted (before that: LINK_HELLO_MAX_PAYLOAD). */
export const LINK_MAX_PAYLOAD = 8 * 1024 * 1024;
/** Relay: max raw bytes per chunk frame (base64 grows it ~4/3; well below LINK_MAX_PAYLOAD). */
export const LINK_RELAY_CHUNK_BYTES = 256 * 1024;
/**
 * Relay flow control (hub -> worker `pause`/`resume`): the hub sends `pause {id}` when a client's response has more than
 * LINK_RELAY_PAUSE_HIGH bytes queued, and `resume {id}` once it drained (the response's `drain`; node flushes its queued chunks as one batch, so there is no reliable earlier point). A worker that honours `pause`
 * stops sending chunks for that id; one that ignores it (older worker) is still bounded by the hub's hard caps
 * (LINK_RELAY_PAUSE_HIGH + LINK_RELAY_HARD_SLACK queued per request, LINK_RELAY_HOST_BUFFERED per host) and is cut off, as before.
 */
export const LINK_RELAY_PAUSE_HIGH = 256 * 1024;
/**
 * Data already in flight when `pause` is sent (worker send queue + kernel socket buffers, several MB on a fast loopback/LAN link) still
 * arrives and must not count against a worker that honours pause: hence 16 MB of slack. The per-HOST cap (LINK_RELAY_HOST_BUFFERED) is the real memory bound.
 */
export const LINK_RELAY_HARD_SLACK = 16 * 1024 * 1024;
/** Relay: max bytes queued on client responses summed over one host's requests; beyond it the request that overflows is cut off. */
export const LINK_RELAY_HOST_BUFFERED = 32 * 1024 * 1024;
/** Relay: max request body the hub tunnels (raw bytes). */
export const LINK_RELAY_MAX_BODY = 2 * 1024 * 1024;
/** Relay: no `res` head within this after `req` = the hub gives up (504) and sends `cancel`. */
export const LINK_RELAY_HEAD_TIMEOUT_MS = 30_000;
/** Relay: max concurrent tunnelled requests per host. */
export const LINK_RELAY_MAX_INFLIGHT = 256;
export const LINK_HELLO_TIMEOUT_MS = 10_000;
export const LINK_HEARTBEAT_MS = 10_000;
export const LINK_DEAD_AFTER_MS = 30_000;

/** Until the hello is accepted the hub accepts only small frames. */
export const LINK_HELLO_MAX_PAYLOAD = 64 * 1024;
export const LINK_MAX_WOLVES = 256;
export const LINK_MAX_DOMAINS = 64;
/** An asleep host that has not come back after this long is shown offline. */
export const LINK_ASLEEP_OFFLINE_MS = 12 * 60 * 60 * 1000;

export const LINK_CLOSE = {
  incompatible: 4001,
  noHello: 4400,
  unauthorized: 4401,
  replaced: 4409,
} as const;

const Id = z.string().min(1).max(64);
const Revisions = z.record(z.string(), z.number().int().nonnegative());

export const LinkWolfSchema = z.object({
  name: z.string().min(1).max(64),
  domains: z.array(z.string().min(1).max(64)).max(LINK_MAX_DOMAINS).default([]),
  /** Additive: this wolf is the pack's librarian (serves the KB). Absent = false / not reported (older worker). */
  librarian: z.boolean().optional(),
  /** Additive: this wolf has KB roots and can serve the read-only KB graph/entry routes. Absent = false / not reported. */
  kbReadable: z.boolean().optional(),
  /** Additive: the wolf's chosen color (wolf.yaml `color`, a palette key). Absent = automatic / not reported. */
  color: z.string().optional().catch(undefined), // lenient on purpose: a bad colour must never fail a hello or wolf.add; hubd filters to THREAD_COLOR_KEYS
});
export type LinkWolf = z.infer<typeof LinkWolfSchema>;

export const LinkErrorCodeSchema = z.enum(["version_mismatch", "unauthorized", "bad_frame", "replaced", "rejected", "internal"]);
export type LinkErrorCode = z.infer<typeof LinkErrorCodeSchema>;

export const LinkHelloSchema = z.object({
  t: z.literal("hello"),
  v: z.number().int().nonnegative(),
  hostId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .max(64),
  laptop: z.boolean(),
  /** Additive: the machine the worker runs on (WOLFPACK_MACHINE or hostname). Several hostIds can share one machine. Absent = older worker. */
  machine: z.string().min(1).max(128).optional(),
  wolves: z.array(LinkWolfSchema).max(LINK_MAX_WOLVES),
  /** Per-domain KB cursors the worker has applied. */
  kbRevisions: Revisions.default({}),
  /** Additive: the command kinds this worker can run (see command.ts). Absent = an older worker = none. A kind this hub does not know (a removed or newer one) is dropped, never a refused hello. */
  commands: z
    .array(z.string().max(64))
    .max(32)
    .transform((kinds) => kinds.flatMap((k) => CommandKindSchema.safeParse(k).data ?? []))
    .optional(),
  /** Additive: the machine's public key for sealed key delivery (used by the Keys task; the command channel only carries it). */
  pubkey: z.string().min(1).max(512).optional(),
  /** Additive: this worker accepts a streamed request body (`req.streamBody`, then hub -> worker `chunk`* + `end`). Absent = an older worker: the hub never sends it a streamed body. */
  relayBody: z.boolean().optional(),
  /** Additive: this worker sends `load` frames while watched (answers `watch`). Absent = an older worker. */
  liveLoad: z.boolean().optional(),
  /** Additive: this worker sends `load.history` when a watch starts, if the welcome has `loadHistory`. */
  loadHistory: z.boolean().optional(),
});
export const LinkWelcomeSchema = z.object({
  t: z.literal("welcome"),
  v: z.number().int().nonnegative(),
  heartbeatMs: z.number().int().positive(),
  deadAfterMs: z.number().int().positive(),
  /** Wolves the hub has retired; the worker must not serve them. */
  retired: z.array(z.string()).default([]),
  /** Wolves the hub refused to register for this host (unknown name, or owned by another host). Operator action needed. */
  rejected: z.array(z.string()).default([]),
  /** Informational: wolves whose self-reported domains differ from what the registry grants. The registry decides; the worker never writes domains. */
  domainMismatch: z.array(z.object({ wolf: z.string(), reported: z.array(z.string()), granted: z.array(z.string()) })).default([]),
  hubRevisions: Revisions.default({}),
  /** Additive: the KB domains the registry grants this host (union over its non-retired wolves). The worker syncs ONLY these. Absent (older hub, or a registry read failed) = keep the current set; only an explicit array replaces it. */
  grantedDomains: z.array(z.string().min(1).max(64)).max(1024).optional(),
  /** Additive: this hub accepts `report` frames. The worker sends them only when it is set, so an old hub never sees an unknown frame. */
  inventory: z.boolean().optional(),
  /** Additive (F5-5): this hub reads `report.wolves` into its presence store. Sent together with `inventory`. */
  presence: z.boolean().optional(),
  /** Additive: this hub reads `workspace.instances` frames. */
  instances: z.boolean().optional(),
  /** Additive: this hub accepts `load` frames and sends `watch`. */
  liveLoad: z.boolean().optional(),
  /** Additive: this hub accepts `load.history` frames. */
  loadHistory: z.boolean().optional(),
});
/** Additive, worker -> hub: the services this worker's machine runs (itself and its wolfds). Replaces the host's previous report. */
export const LinkReportSchema = z.object({
  t: z.literal("report"),
  entries: z.array(InventoryEntrySchema).max(INVENTORY_MAX_ENTRIES),
  /** Additive (F5-5): each wolf of this machine with its wolfd probe result and thread focus. Absent = an older worker (the hub then counts its pack wolves online by the link alone; TODO(F18) drop that). F12 owns the final frame. */
  wolves: z.array(PresenceWolfReportSchema).max(PRESENCE_MAX_WOLVES).optional(),
});
/** Additive, hub -> worker: the host's granted KB domain union changed (registry edit, wolf.add accepted, retire). Replaces the previous set. */
export const LinkGrantsSchema = z.object({ t: z.literal("grants"), domains: z.array(z.string().min(1).max(64)).max(1024) });
/** Additive, worker -> hub: the workspace checkouts this host has. Replaces the host's previous rows. One row per (wolf, workspace); a duplicate in one frame collapses, last wins. Sent only when welcome has `instances`. An older hub answers an unknown frame with bad_frame, so the worker waits for the flag. */
export const LinkWorkspaceInstancesSchema = z.object({
  t: z.literal("workspace.instances"),
  instances: z
    .array(ReportedInstanceSchema)
    .max(256)
    .transform((l) => [...new Map(l.map((i) => [`${i.wolf}:${i.workspace}`, i] as const)).values()]),
});
export const LinkWolfAddSchema = z.object({ t: z.literal("wolf.add"), wolf: LinkWolfSchema });
export const LinkWolfRemoveSchema = z.object({ t: z.literal("wolf.remove"), name: z.string().min(1).max(64) });
export const LinkPingSchema = z.object({ t: z.literal("ping"), n: z.number().int() });
export const LinkPongSchema = z.object({ t: z.literal("pong"), n: z.number().int() });
export const LinkSleepSchema = z.object({ t: z.literal("sleep") });
export const LinkByeSchema = z.object({ t: z.literal("bye") });
export const LinkErrorSchema = z.object({
  t: z.literal("error"),
  code: LinkErrorCodeSchema,
  message: z.string().optional(),
  details: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});

/**
 * Hub -> worker hint (additive, link protocol 1): domain `domain` reached revision `rev` under `epoch`. Sent only to hosts whose
 * non-retired wolves (per the registry) subscribe to the domain. The worker pulls the data over HTTP (GET /v1/kb/domains/:d/changes);
 * the frame carries no content and may be lost or coalesced: polling and sync-on-reconnect still converge.
 * A rotation of the domain epoch after a hub persist failure is NOT pushed: the worker notices it on the next write's push or its poll.
 */
export const LinkKbChangedSchema = z.object({
  t: z.literal("kb.changed"),
  domain: z.string().min(1).max(64),
  rev: z.number().int().nonnegative(),
  epoch: z.string().min(1).max(128),
});

// Relay frames.
export const LinkReqSchema = z.object({
  t: z.literal("req"),
  id: Id,
  method: z.string().min(1),
  path: z.string().min(1),
  headers: z.record(z.string(), z.string()).default({}),
  wolf: z.string().optional(),
  /** Additive: request body, base64 (at most LINK_RELAY_MAX_BODY raw bytes). Absent = no body. */
  body: z.string().optional(),
  /**
   * Additive: the body is not in this frame but follows as hub -> worker `chunk` frames (b64, seq from 0, each at most LINK_RELAY_CHUNK_BYTES raw) and a final `end`.
   * Sent only to a worker whose hello says `relayBody`. The worker pipes the chunks to its local request and sends `pause` / `resume` (worker -> hub) to hold the hub's reading.
   * A `cancel` from the hub stops it. Mutually exclusive with `body`.
   */
  streamBody: z.boolean().optional(),
  /** Additive: the declared body length of a streamed body (the client's Content-Length), when known. */
  contentLength: z.number().int().nonnegative().optional(),
});
export const LinkResSchema = z.object({ t: z.literal("res"), id: Id, status: z.number().int(), headers: z.record(z.string(), z.string()).default({}) });
/** `data` is base64 when `enc` is "b64" (what workerd sends; at most LINK_RELAY_CHUNK_BYTES raw), else UTF-8 text. */
export const LinkChunkSchema = z.object({
  t: z.literal("chunk"),
  id: Id,
  data: z.string(),
  seq: z.number().int().nonnegative(),
  enc: z.enum(["b64", "utf8"]).optional(),
});
export const LinkEndSchema = z.object({ t: z.literal("end"), id: Id });
export const LinkCancelSchema = z.object({ t: z.literal("cancel"), id: Id });
/** Additive (hub -> worker): stop / restart sending `chunk` frames for this request. Idempotent; unknown ids are ignored. */
export const LinkPauseSchema = z.object({ t: z.literal("pause"), id: Id });
export const LinkResumeSchema = z.object({ t: z.literal("resume"), id: Id });
export const LinkRerrSchema = z.object({ t: z.literal("rerr"), id: Id, code: z.string().min(1), message: z.string().optional() });

// Contribution + receipt frames (additive; LINK_PROTOCOL_VERSION unchanged).
// worker -> hub  contribute      one outbox item. `id` is the idempotency id (stable across retries; the hub dedups on hostId+id, persisted).
//                                `wolf` must be owned by the sending host (registry). `contribution` is the same JSON the HTTP route takes.
// hub -> worker  contribute.ack  accepted | duplicate (both: drop the item) | rejected (terminal: do NOT retry; `code` says why).
// hub -> worker  receipt         a librarian receipt for `wolf` (file `name`, text `content`); `id` is stable per receipt content.
// worker -> hub  receipt.ack     the worker durably wrote the receipt; the hub stops resending it. Unacked receipts are resent on reconnect.
export const LINK_CONTRIBUTION_MAX_BYTES = 1024 * 1024;
export const LINK_RECEIPT_MAX_BYTES = 256 * 1024;
export const LinkContributeSchema = z.object({
  t: z.literal("contribute"),
  id: z.string().min(1).max(128),
  wolf: z.string().min(1).max(64),
  contribution: z.record(z.string(), z.unknown()),
});
export const LinkContributeAckCodeSchema = z.enum(["foreign_wolf", "too_large", "invalid", "internal", "knowledge_off", "no_role"]);
export type LinkContributeAckCode = z.infer<typeof LinkContributeAckCodeSchema>;
export const LinkContributeAckSchema = z.object({
  t: z.literal("contribute.ack"),
  id: z.string().min(1).max(128),
  status: z.enum(["accepted", "duplicate", "rejected"]),
  code: LinkContributeAckCodeSchema.optional(),
  message: z.string().optional(),
});
export const LinkReceiptSchema = z.object({
  t: z.literal("receipt"),
  id: z.string().min(1).max(128),
  wolf: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  content: z.string(),
});
export const LinkReceiptAckSchema = z.object({ t: z.literal("receipt.ack"), id: z.string().min(1).max(128) });
export type LinkContribute = z.infer<typeof LinkContributeSchema>;
export type LinkContributeAck = z.infer<typeof LinkContributeAckSchema>;
export type LinkReceipt = z.infer<typeof LinkReceiptSchema>;

/** Live load (additive). Hub -> worker: start or stop sending `load` frames. */
export const LinkWatchSchema = z.object({ t: z.literal("watch"), on: z.boolean() });
/** Worker -> hub: the machine's load now; the hub stamps the receive time. */
export const LinkLoadSchema = z.object({ t: z.literal("load"), load: MachineLoadSchema });
export type LinkWatch = z.infer<typeof LinkWatchSchema>;
export type LinkLoad = z.infer<typeof LinkLoadSchema>;
/** Live load timing. */
export const LIVE_LOAD_INTERVAL_MS = 1000;
export const WATCH_RENEW_MS = 20_000;
export const WATCH_TTL_MS = 60_000;
export const WATCH_DEADMAN_MS = 90_000;
export const LIVE_LOAD_EVENT_THROTTLE_MS = 500;

export const LinkFrameSchema = z.discriminatedUnion("t", [
  LinkContributeSchema,
  LinkContributeAckSchema,
  LinkReceiptSchema,
  LinkReceiptAckSchema,
  LinkHelloSchema,
  LinkWelcomeSchema,
  LinkReportSchema,
  LinkWorkspaceInstancesSchema,
  LinkWolfAddSchema,
  LinkWolfRemoveSchema,
  LinkPingSchema,
  LinkPongSchema,
  LinkSleepSchema,
  LinkByeSchema,
  LinkErrorSchema,
  LinkKbChangedSchema,
  LinkGrantsSchema,
  LinkReqSchema,
  LinkResSchema,
  LinkChunkSchema,
  LinkEndSchema,
  LinkCancelSchema,
  LinkRerrSchema,
  LinkPauseSchema,
  LinkResumeSchema,
  LinkCmdSchema,
  LinkCmdResultSchema,
  LinkWatchSchema,
  LinkLoadSchema,
  LinkLoadHistorySchema,
]);
export type LinkFrame = z.infer<typeof LinkFrameSchema>;
export type LinkCmd = z.infer<typeof LinkCmdSchema>;
export type LinkCmdResult = z.infer<typeof LinkCmdResultSchema>;
export type LinkHello = z.infer<typeof LinkHelloSchema>;
export type LinkReport = z.infer<typeof LinkReportSchema>;
export type LinkGrants = z.infer<typeof LinkGrantsSchema>;
export type LinkKbChanged = z.infer<typeof LinkKbChangedSchema>;
export type LinkWelcome = z.infer<typeof LinkWelcomeSchema>;

export type ParsedFrame = { ok: true; frame: LinkFrame } | { ok: false; reason: string };
/** Parse one text frame. Never throws. */
export function parseLinkFrame(text: string): ParsedFrame {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not JSON" };
  }
  const r = LinkFrameSchema.safeParse(raw);
  if (!r.success) {
    const t = raw && typeof raw === "object" ? (raw as { t?: unknown }).t : undefined;
    return { ok: false, reason: typeof t === "string" ? `bad or unknown frame "${t.slice(0, 40)}"` : "missing t" };
  }
  return { ok: true, frame: r.data };
}
export const encodeLinkFrame = (f: LinkFrame): string => JSON.stringify(f);

// ---------------------------------------------------------------- thread frames (F15)
/**
 * Thread frames: the hub's frame-aware view of a thread SSE stream (GET /v1/threads/:id/stream) that a machine tunnels over the link.
 * No new link frame type and no version bump: the machine answers `req` with `res` + `chunk*` carrying wolfd's SSE text unchanged
 * (`id: <boot>:<seq>\ndata: <ThreadEvent JSON>\n\n`, then `data: [DONE]\n\n`; `: ka` comments are keepalives, not frames).
 * The relay splits the chunk text into SSE blocks and parses each with `parseThreadFrame`. `kind` follows wolfd's event names:
 * `snapshot` (resync baseline), `error` (an error event), `done` (the [DONE] marker, no cursor), else `event`.
 */
export const THREAD_CURSOR_RE = /^[A-Za-z0-9_.-]{1,64}:\d{1,15}$/;
export const LinkThreadFrameSchema = z
  .object({
    cursor: z.string().regex(THREAD_CURSOR_RE).optional(),
    kind: z.enum(["event", "snapshot", "done", "error"]),
    data: z.unknown().optional(),
  })
  .refine((f) => f.kind === "done" || (f.cursor !== undefined && f.data !== undefined), { message: "cursor and data required" });
export type LinkThreadFrame = z.infer<typeof LinkThreadFrameSchema>;

/** Editable defaults for the hub's thread relay (hub options override each). */
export const THREAD_RELAY_DEFAULTS = {
  /** Frames the hub keeps per live thread for resume. */
  ringFrames: 200,
  /** Ping on an idle client stream. */
  pingMs: 25_000,
  /** A client stream with this many bytes queued and no progress for stallMs is closed. */
  stallBytes: LINK_RELAY_PAUSE_HIGH,
  stallMs: 30_000,
  /** Upload limit (bytes) for thread attachments; same as the machine's limit. */
  attachmentMaxBytes: ATTACHMENT_MAX_BYTES,
  /** The hub closes a thread's upstream stream this long after its last subscriber left (the ring goes with it). */
  idleCloseMs: 30_000,
  /** No `res` head within this = 504 machine_timeout. */
  headTimeoutMs: LINK_RELAY_HEAD_TIMEOUT_MS,
  /** A streamed upload whose client sends nothing for this long (while the hub is reading) = 408 request_timeout. */
  uploadIdleMs: 30_000,
  /** Streamed uploads the hub holds at once (each can hold about 1 MiB on the machine's socket); more get 503 busy. */
  maxUploads: 8,
} as const;
export type ThreadRelaySettings = { -readonly [K in keyof typeof THREAD_RELAY_DEFAULTS]: number };

export type ParsedThreadFrame = { ok: true; frame: LinkThreadFrame } | { ok: false; reason: string };
const SSE_DONE_MARK = "[DONE]";
/** Parse one SSE block (lines `id:`, `data:`; `:` comments ignored) into a thread frame. Never throws. */
export function parseThreadFrame(block: string): ParsedThreadFrame {
  let id: string | undefined;
  const data: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line === "" || line.startsWith(":")) continue;
    if (line.startsWith("id:")) id = line.slice(3).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  if (!data.length) return { ok: false, reason: "no data" };
  const text = data.join("\n");
  let frame: unknown;
  if (text === SSE_DONE_MARK) frame = { kind: "done" };
  else {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, reason: "data is not JSON" };
    }
    const type = json && typeof json === "object" ? (json as { type?: unknown }).type : undefined;
    if (typeof type !== "string") return { ok: false, reason: "event has no type" };
    frame = { cursor: id, kind: type === "snapshot" ? "snapshot" : type === "error" ? "error" : "event", data: json };
  }
  const r = LinkThreadFrameSchema.safeParse(frame);
  return r.success ? { ok: true, frame: r.data } : { ok: false, reason: "bad cursor or missing data" };
}

/** Same major version = compatible. */
export const linkCompatible = (v: number): boolean => Math.floor(v) === LINK_PROTOCOL_VERSION;

export const LinkPresenceSchema = z.enum(["online", "asleep", "offline"]);
export type LinkPresence = z.infer<typeof LinkPresenceSchema>;
