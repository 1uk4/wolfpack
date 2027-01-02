import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { GENERIC_CODE_BY_STATUS, V1_ROUTES } from "@wolfpack/protocol";
import { HubError } from "./errors.js";

/** Per-route request body cap; later routes (KB commits) pass their own. */
export const WORK_BODY_LIMIT = 2 * 1024 * 1024;

const UNAVAILABLE_HEADER = "x-wolfpack-unavailable";

/**
 * Read a JSON body. Called only AFTER auth/route/actor checks (dispatch authenticates before any route case reads a body).
 * Rejects early on Content-Length, checks the running size before buffering each chunk, and gives up after `timeoutMs`.
 * An oversized or timed-out request is drained/dropped so the error response can be delivered.
 */
export function readJson(req: IncomingMessage, o: { maxBytes: number; timeoutMs: number }): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    const fail = (e: HubError, drain: boolean) => {
      clearTimeout(timer);
      // Detach everything so nothing (e.g. `end`) parses the partial chunks afterwards.
      req.removeAllListeners("data");
      req.removeAllListeners("end");
      req.removeAllListeners("error");
      req.on("error", () => {}); // a late socket error must not become an unhandled 'error' event
      if (drain) req.resume();
      reject(e);
    };
    const timer = setTimeout(() => fail(new HubError("invalid_request", "timed out reading the request body"), false), o.timeoutMs);
    if (Number.isFinite(declared) && declared > o.maxBytes)
      return fail(new HubError("invalid_request", `request body too large (limit ${o.maxBytes} bytes)`), true);
    const chunks: Buffer[] = [];
    let n = 0;
    req.on("data", (c: Buffer) => {
      if (n + c.length > o.maxBytes) return fail(new HubError("invalid_request", `request body too large (limit ${o.maxBytes} bytes)`), true);
      n += c.length;
      chunks.push(c);
    });
    req.once("error", () => fail(new HubError("invalid_request", "request aborted"), false));
    req.once("end", () => {
      clearTimeout(timer);
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new HubError("invalid_request", "body is not valid JSON"));
      }
    });
  });
}
export function parseBody<T>(
  schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } },
  raw: unknown,
): T {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  throw new HubError("invalid_request", r.error.issues.map((i) => `${i.path.map(String).join(".") || "body"}: ${i.message}`).join("; "));
}

/** The v1 route table by `METHOD /path`: its body schemas are what the hub checks before it relays or applies a write (decision 0106). */
export const V1_BY_KEY = new Map(V1_ROUTES.map((r) => [`${r.method} ${r.path}`, r]));
/** Check a body against its route's v1 body schema; an unknown field is 400 `invalid_request`. The handlers still parse their own, looser, form. */
export function checkV1Body(method: string, path: string, raw: unknown): void {
  const schema = V1_BY_KEY.get(`${method} ${path}`)?.body;
  if (schema) parseBody(schema as never, raw);
}

/** A day summary: 5000 rows of about 250 bytes, with headroom. */
export const USAGE_BODY_LIMIT = 2 * 1024 * 1024;
export const LIMITS_BODY_LIMIT = 256 * 1024;

/** An error answer (status 400 and up) with its `requestId`; a success body is returned as it is. */
function stamped(status: number, body: unknown): unknown {
  if (status < 400) return body;
  const inner = (body as { error?: unknown } | null)?.error;
  // A body that is not an envelope is passed on as it is: stamping it would make `{error: {requestId}}`.
  return inner && typeof inner === "object" ? { error: { ...inner, requestId: randomUUID() } } : body;
}

/** An answer of a keyed /v1/work write: an item-shaped body carries its `etag`, which is also the `ETag` header (quoted). */
export function sendWork(res: ServerResponse, status: number, body: unknown): void {
  body = stamped(status, body);
  const etag = (body as { etag?: unknown } | null)?.etag;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
    ...(typeof etag === "string" ? { ETag: `"${etag}"` } : {}),
  });
  res.end(text);
}

/** A machine command's answer: 200 is the result itself; a 409 (not_sent_*) or 504 (timeout) is an envelope with the command result under `error.details` (decision 0106). */
export function sendResult(res: ServerResponse, status: number, body: unknown): void {
  if (status >= 400)
    body = {
      error: {
        code: GENERIC_CODE_BY_STATUS[status] ?? (status >= 500 ? "engine_error" : "invalid_request"),
        message: typeof (body as { message?: unknown } | null)?.message === "string" ? (body as { message: string }).message : `HTTP ${status}`,
        details: body,
      },
    };
  body = stamped(status, body);
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

/** A list the browser keeps and asks about each time: 304 only when its ETag (body and unavailable wolves) is the one held. */
export function sendRevalidated(req: IncomingMessage, res: ServerResponse, headers: Record<string, unknown>, body: Buffer | string): void {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v as string]));
  const etag = `"${createHash("sha256")
    .update(`${h[UNAVAILABLE_HEADER] ?? ""}\n`)
    .update(body)
    .digest("base64url")}"`;
  const kept = { ETag: etag, "Cache-Control": "private, no-cache" };
  const held = req.headers["if-none-match"];
  if (held?.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
    res.writeHead(304, kept);
    return void res.end();
  }
  delete h["content-length"];
  res.writeHead(200, { ...h, ...kept, "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

/** Every answer of 400 and up is a v1 envelope `{error: {code, message, details?}}` built by the caller (see `v1Error`); this adds its `requestId`. */
export function send(res: ServerResponse, status: number, body: unknown): void {
  body = stamped(status, body);
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}
