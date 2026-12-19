import { randomUUID } from "node:crypto";
/** Error answers and header rules of the relay: the v1 envelope, a worker's held error, the reshaped 2xx answer and the headers that never cross the link. */
import type { ServerResponse } from "node:http";
import {
  V1_ERROR_STATUS,
  GENERIC_CODE_BY_STATUS,
  LEGACY_TO_V1_CODE,
  type V1ErrorCode,
} from "@wolfpack/protocol";
import { ERR_BODY_MAX } from "./context.js";
import type { ThreadListEntry } from "./context.js";

/** Request headers that never cross the link (credentials of the hub hop, hop-by-hop, framing). */
export const DROP_REQ = new Set(["authorization", "x-api-key", "cookie", "host", "connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "content-length", "proxy-authorization", "x-wolfpack-actor", "expect"]);
export const DROP_RES = (k: string) => ["connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "proxy-authenticate", "proxy-authorization", "content-length", "set-cookie", "set-cookie2", "host"].includes(k) || k.startsWith("access-control-");

/** The unavailable-wolves header: percent-encoded JSON, at most this many entries, each message cut to this many characters. */
const UNAVAILABLE_MAX_ENTRIES = 50;
const UNAVAILABLE_MAX_MESSAGE = 120;

/**
 * A wolfd released before the v1 page shape (e.g. 0.9.0-main.10) answers the children list as `{threads}`; the SDK reads `{items, next}`
 * (listThreads reshapes the same way). The other thread routes of that wolfd already match the v1 schemas (checked against
 * wolfd/v0.9.0-main.10: thread detail, PATCH, submit, card answer and skip), so only this one is reshaped.
 */
const CHILDREN_PATH = /^\/v1\/threads\/[^/?]+\/children(\?|$)/;
export function reshapeFor(path: string): ((body: unknown) => unknown) | undefined {
  if (!CHILDREN_PATH.test(path)) return undefined;
  return (body) => {
    const b = body as { items?: unknown; threads?: unknown } | null;
    const list = Array.isArray(b?.items) ? b.items : b?.threads;
    if (!Array.isArray(list)) throw new Error("no list");
    return { items: list, next: null };
  };
}

export function encodeUnavailable(list: ThreadListEntry[]): string {
  const cut = list.slice(0, UNAVAILABLE_MAX_ENTRIES).map((e) => (e.error === undefined ? e : { ...e, error: e.error.slice(0, UNAVAILABLE_MAX_MESSAGE) }));
  return encodeURIComponent(JSON.stringify(cut));
}

export function envelope(res: ServerResponse, status: number, code: V1ErrorCode, message: string, retryable: boolean, details?: Record<string, string>): void {
  if (res.headersSent) return void res.destroy();
  sendV1Error(res, code, message, details, {}, status);
}

/** The one writer of an error answer: the v1 envelope with its code's status. A relayed engine_error that was a 503 is a machine that is not reachable. */
export function sendV1Error(res: ServerResponse, code: V1ErrorCode, message: string, details?: Record<string, unknown>, headers: Record<string, string> = {}, relayedStatus?: number): void {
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
export function relayWorkerError(res: ServerResponse, status: number, parsed: unknown, headers: Record<string, string> = {}): void {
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

/** A held worker error answer, sent as the v1 envelope; an over-size or unreadable body keeps only its status. */
export function answerWorkerError(res: ServerResponse, err: { status: number; headers: Record<string, string>; chunks: Buffer[]; size: number }): void {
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
export function answerReshaped(res: ServerResponse, held: { status: number; headers: Record<string, string>; chunks: Buffer[] }, fn: (body: unknown) => unknown): void {
  let out: string;
  try {
    out = JSON.stringify(fn(JSON.parse(Buffer.concat(held.chunks).toString("utf8"))));
  } catch {
    return envelope(res, 502, "engine_error", "worker answered a body the hub could not read", true);
  }
  res.writeHead(held.status, { ...held.headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(out) });
  res.end(out);
}

