/**
 * Idempotency for /v1/work writes. A wolf that could not reach the hub saves its write and resends it later with the same
 * `Idempotency-Key`; a write that did land before the wolf gave up (a timeout after the hub applied it) must not apply twice.
 * Each key keeps the first successful answer, so a resend gets that answer (a resent create returns the item it made).
 *
 * GUARANTEE: a resend within the retention period (default 7 days, KEEP_MS; a hub setting, see `keepMs`) of the first answer is
 * deduplicated, however many other writes happen in between (eviction is by age only; there is no count cap). A resend after that
 * applies again.
 * BODY HASH: each record carries `h` = requestHash(method, route, body). The same key with the same hash replays the stored answer;
 * the same key with a different hash is a 422 `idempotency_mismatch` (the key was reused for another request).
 * ON DISK the hash is the field `bodyHash` (F1c's name); older lines call it `h` and still load.
 * HASH-LESS LINES: a line with neither `bodyHash` nor `h` (written before 2026-11-08, long past the keep window) is skipped on load
 * and counted in a log line. An expired line (older than the keep window) is dropped on load too. The file is rewritten once at load when any line was dropped, normalised or read from `h`.
 * The hash covers method + route pathname + canonical body. NOT the query string and NOT If-Match: If-Match is checked against current
 * state when the write executes, so a resend with another If-Match is still the same request.
 * KEY SCOPE: callers pass JSON.stringify([actor kind, actor id, Idempotency-Key]) (`[kind, id, key]`), so keys survive an export/import.
 * EXPORT: `hubd export` carries this file (link/work-idempotency.jsonl) so keys survive a move to a new data dir.
 *
 * Append-only JSONL, fsynced per add, compacted when expired lines dominate. Survives a torn last line (skipped on load; the
 * next add starts on a fresh line).
 * WRITES: <dataDir>/link/work-idempotency.jsonl (0600).
 */
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { GENERIC_CODE_BY_STATUS, V1_ERROR_STATUS, type V1ErrorCode } from "@wolfpack/protocol";

/** Rewrites on-disk idempotency records written before v1 (flat `{error, code}` bodies): legacy code to v1 code, the legacy name kept in `details.reason`. */
const PRE_V1_CODE: Readonly<Record<string, { code: V1ErrorCode; reason?: string }>> = {
  unauthorized: { code: "unauthenticated" },
  request_forbidden: { code: "forbidden", reason: "request_forbidden" },
  memory_busy: { code: "busy", reason: "memory_busy" },
  thread_running: { code: "busy", reason: "thread_running" },
  request_pending: { code: "conflict", reason: "request_pending" },
};
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { HubError } from "../../server/errors.js";

export interface StoredAnswer {
  status: number;
  body: unknown;
  /** requestHash of the request that made this answer; always present. */
  hash: string;
}

/** How long a key is remembered. A wolf's outbox replays well within this; an outage longer than a week is not deduplicated. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

interface Entry extends StoredAnswer {
  t: number;
}

/** Message of the 422 `idempotency_mismatch` answer: the key was already used for a different request. */
export const IDEMPOTENCY_MISMATCH_MESSAGE = "this Idempotency-Key was used for a different request";

/** JSON with object keys sorted at every depth, so the same body hashes the same whatever its key order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** sha-256 hex over `METHOD \n route path \n canonical JSON of the parsed body` (no body = `null`). The query string is not part of it. */
export function requestHash(method: string, route: string, body: unknown): string {
  return createHash("sha256")
    .update(`${method}\n${route}\n${canonical(body)}`)
    .digest("hex");
}

export class WorkIdempotency {
  /** Insertion order = answer time order, so the oldest key is always first. */
  private m = new Map<string, Entry>();
  private lines = 0;
  private needNewline = false;
  private now: () => number;

  private keepMs: number;

  constructor(
    private file: string,
    opts: { now?: () => number; keepMs?: number } = {},
    private files: SyncFilePort = createSyncFilePort(),
  ) {
    this.now = opts.now ?? Date.now;
    this.keepMs = opts.keepMs ?? KEEP_MS;
    files.ensureDir(dirname(file));
    const text = files.read(file) ?? "";
    if (text.length) {
      try {
        files.chmod(file, 0o600);
      } catch {
        /* best effort: an imported or older file may be wider */
      }
    }
    if (text.length && !text.endsWith("\n")) this.needNewline = true;
    // Load and compact run synchronously once, at hub start-up (the constructor), before any request is served.
    const cutoff = this.now() - this.keepMs;
    let skipped = 0;
    let expired = 0;
    let normalised = false;
    for (const l of text.split("\n")) {
      if (!l) continue;
      try {
        const o = JSON.parse(l) as { k?: unknown; s?: unknown; b?: unknown; t?: unknown; bodyHash?: unknown; h?: unknown };
        if (typeof o.k === "string" && typeof o.s === "number" && !this.m.has(o.k)) {
          const hash = o.bodyHash ?? o.h;
          if (typeof hash !== "string") {
            skipped++;
            continue;
          }
          if (typeof o.bodyHash !== "string") normalised = true;
          // A line without a time (written before times were kept) gets time 0: it is the oldest, so it is evicted on load and the
          // map stays oldest-first (evict stops at the first fresh key).
          // A stored refusal in the old flat shape `{error: "text", code}` becomes the v1 envelope, so a replay answers in the v1 shape.
          let body = o.b;
          const flat = body as { error?: unknown; code?: unknown; details?: unknown } | null;
          if (o.s >= 400 && flat && typeof flat.error === "string") {
            const mapped = typeof flat.code === "string" && Object.prototype.hasOwnProperty.call(PRE_V1_CODE, flat.code) ? PRE_V1_CODE[flat.code] : undefined;
            const code = mapped
              ? mapped.code
              : typeof flat.code === "string" && flat.code in V1_ERROR_STATUS
                ? flat.code
                : (GENERIC_CODE_BY_STATUS[o.s] ?? "invalid_request");
            const reason = mapped?.reason;
            const details =
              reason || flat.details ? { ...(flat.details && typeof flat.details === "object" ? flat.details : {}), ...(reason ? { reason } : {}) } : undefined;
            body = { error: { code, message: flat.error, ...(details ? { details } : {}) } };
            normalised = true;
          }
          const t = typeof o.t === "number" ? o.t : 0;
          // An expired record is dropped here whatever its place in the file (evict only stops at the first fresh key).
          if (t < cutoff) {
            expired++;
            continue;
          }
          this.m.set(o.k, { status: o.s, body, t, hash });
          this.lines++;
        }
      } catch {
        /* torn line: skip */
      }
    }
    this.evict();
    if (skipped || expired) console.log(`hubd: work idempotency: dropped ${skipped} hash-less and ${expired} expired record(s)`);
    if (skipped || expired || normalised) this.compact();
  }

  get(key: string): StoredAnswer | undefined {
    this.evict();
    const e = this.m.get(key);
    return e ? { status: e.status, body: e.body, hash: e.hash } : undefined;
  }

  add(key: string, answer: StoredAnswer): void {
    if (this.m.has(key)) return;
    const t = this.now();
    this.files.appendFsync(
      this.file,
      (this.needNewline ? "\n" : "") + JSON.stringify({ k: key, s: answer.status, b: answer.body, t, bodyHash: answer.hash }) + "\n",
      0o600,
    );
    this.needNewline = false;
    this.m.set(key, { ...answer, t });
    this.lines++;
    this.evict();
    if (this.lines > 2 * this.m.size + 1000) this.compact();
  }

  /** Drop keys older than the retention period (oldest first; stops at the first fresh one). */
  private evict(): void {
    const cutoff = this.now() - this.keepMs;
    for (const [k, e] of this.m) {
      if (e.t >= cutoff) break;
      this.m.delete(k);
    }
  }

  private compact(): void {
    this.files.replaceFsync(
      this.file,
      [...this.m].map(([k, e]) => JSON.stringify({ k, s: e.status, b: e.body, t: e.t, bodyHash: e.hash }) + "\n").join(""),
      0o600,
    );
    this.lines = this.m.size;
    this.needNewline = false;
  }
}

/** The key a request carries, or undefined without one. A key that is present but not bounded and printable is a 400. */
export function idempotencyKeyOf(header: string | string[] | undefined): string | undefined {
  if (header === undefined) return undefined;
  const v = Array.isArray(header) ? header[0] : header;
  if (typeof v === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(v)) return v;
  throw new HubError("invalid_request", "Idempotency-Key must be 1-128 characters of A-Z a-z 0-9 . _ : -");
}
