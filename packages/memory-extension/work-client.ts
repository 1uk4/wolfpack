/**
 * Work client: the wolf's typed client for the hub's `/v1/work` (Bearer token; no second Work API).
 *
 * Reads WORK_ENDPOINT (the hub base URL) and WORK_TOKEN from env.
 */

import { type WorkItem, doneStageName, kindOfRole, roleOfWorkKind } from "@wolfpack/kb-core";
import type { CreateWorkInput, WorkQuery } from "@wolfpack/kb-store/client";
import { WorkConflictError, fetchWorkItem, sharingWorkReads, turnActorHeaders, type RollupClient } from "@wolfpack/memory";
import { createV1Client, V1ClientError } from "@wolfpack/client";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { answerFromCopy, copyEtag, copyLine, loadCopy } from "./work-copy.js";

/** Set by the extension bundler (esbuild define) to this package's version: a bundled CommonJS build has no import.meta.url. */
declare const __WOLFPACK_EXT_VERSION__: string | undefined;

/** This package's version for the client id the SDK sends (`name/semver`): baked in at bundle time, else read beside the source, else a valid placeholder. Never a non-semver. */
const CLIENT_VERSION: string = (() => {
  const SEMVER = /^\d+\.\d+\.\d+/;
  if (typeof __WOLFPACK_EXT_VERSION__ === "string" && SEMVER.test(__WOLFPACK_EXT_VERSION__)) return __WOLFPACK_EXT_VERSION__;
  try {
    const v = String((JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version?: string }).version ?? "");
    if (SEMVER.test(v)) return v;
  } catch {
    /* bundled without the define, or no package.json beside it */
  }
  return "0.0.0";
})();

/** Causes already warned about, so a 30 s flush does not repeat itself. */
const warned = new Set<string>();
function warnOnce(cause: string, text: string): void {
  if (warned.has(cause)) return;
  warned.add(cause);
  console.warn(`[work-client] ${text}`);
}

/** Every Work call gives up after this long: binding self-detection must never hang a prompt or a tool. */
export const WORK_TIMEOUT_MS = 3000;

/** Graduation reads a whole domain and runs on the owner's say-so, so it may wait much longer than a binding lookup. */
export const GRADUATION_TIMEOUT_MS = 60_000;

/** Thrown for a write the hub refused because its work store is read-only. The message is what the model sees. */
export class WorkStoreReadOnlyError extends Error {
  readonly code = "work_store_read_only";
  constructor() {
    super(
      "The work store is read-only on this host: you can read work items, but creating or changing them is not possible here, and nothing was changed. Do not retry; tell the owner that work writes are turned off for this wolf.",
    );
    this.name = "WorkStoreReadOnlyError";
  }
}

/** Thrown for a write the hub refused with a permission error (EACCES/EPERM). The message is what the model sees. */
export class WorkStorePermissionError extends Error {
  readonly code = "work_store_permission_denied";
  constructor() {
    super(
      "The hub's work store refused this write with a permission error, so nothing was changed. This looks like a permission fault on the hub, not a deliberate setting. Do not retry; tell the owner to check the hub's permissions on the work store.",
    );
    this.name = "WorkStorePermissionError";
  }
}

/** What the model sees for the hub's typed refusals of a work write: what happened, whether a retry can help, and who to ask. */
const REFUSAL_TEXT: Record<string, string> = {
  not_assignee:
    "Refused: you are not the assignee of this item, so you cannot change it. Nothing was changed. Do not retry; an assign request may have been filed for the owner to approve.",
  request_forbidden: "Refused: only the owner can approve or reject requests. Nothing was changed. Do not retry; ask the owner.",
  log_full: "Refused: this item's Record is full. Nothing was changed. Do not retry the same line; fold or shorten the Record first, or tell the owner.",
  record_closed: "Refused: the item is archived, so its Record is closed. Nothing was changed. Do not retry.",
};

/** A refusal the hub typed (not_assignee, log_full, ...): the same text the model always saw, plus the code and details (a filed request's id). */
export class WorkRefusedError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly details?: Record<string, unknown>,
    readonly status?: number,
  ) {
    super(message);
    this.name = "WorkRefusedError";
  }
}

/** A (method, path) the SDK has no op for: a caller bug or an old queued file. Never a hub fault, so never queued or replayed. */
class NoSdkOpError extends Error {}

/** The SDK client could not be built (e.g. a malformed client id): a local fault, never a hub outage. */
class LocalSdkError extends Error {}

/** What the model sees for a write that was saved for later instead of reaching the hub. */
const QUEUED_TEXT = "Queued, hub unreachable: the change is saved on this host and will be sent, in order, once the hub is back. Do not retry it.";

/** Thrown by a write that was saved in the outbox instead of reaching the hub. Nothing is lost; the caller reports QUEUED_TEXT, not a failure. */
export class WorkQueuedError extends Error {
  readonly code = "work_write_queued";
  constructor() {
    super(QUEUED_TEXT);
    this.name = "WorkQueuedError";
  }
}

/** `ifMatch`: the local work copy's etag when the write was made offline (F12 task 7); the replay sends it so a stale one raises the hub's conflict card. */
interface QueuedWrite {
  key: string;
  method: string;
  path: string;
  body?: unknown;
  ifMatch?: string;
}
type Sent =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; data: Record<string, unknown>; local?: true }
  | { unreachable: true; error: unknown; status?: number };

/** `<hybrid ms, 15>-<pid, 10>-<seq, 6>-<key>.json`: sorted by name = the order the writes were made in (see stamp). */
const QUEUE_FILE = /^\d{15}-\d{10}-\d{6}-[A-Za-z0-9-]+\.json$/;
/** Outbox dirs being flushed in this process: several clients (withTimeout copies) share one dir and must not send a file twice. */
const flushingDirs = new Set<string>();
let seq = 0;

/** A lock older than this is a holder that hung or crashed with its pid reused: taken over. */
const OUTBOX_LOCK_STALE_MS = 2 * 60_000;
/** A temp file older than this is a write that crashed before its rename: removed (its write was never queued). */
const OUTBOX_TMP_STALE_MS = 60_000;
/** A write the hub answered with a 5xx this many times on replay is taken for one that can never succeed: moved to rejected/. */
const OUTBOX_MAX_ATTEMPTS = 20;
/** Two 5xx answers closer together than this count as one try toward OUTBOX_MAX_ATTEMPTS. */
const OUTBOX_ATTEMPT_SPACING_MS = 30_000;
/** How long a new write waits for the lock (another process sending one write) before it is saved without it. */
const LOCK_WAIT_MS = 10_000;

const errno = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Is that process still running? EPERM: it runs as another user, so yes. */
function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errno(e) === "EPERM";
  }
}

/** A lock file with no readable pid (torn, or not ours) is taken over only once it is older than this. */
const LOCK_UNPARSEABLE_STALE_MS = 5_000;

/** Create `file` holding `content` atomically: written to a unique temp file, then hard-linked into place. False when it exists. */
function linkInto(dir: string, file: string, content: string): boolean {
  const tmp = join(dir, `.lock-${process.pid}-${randomUUID()}.tmp`);
  writeFileSync(tmp, content, { mode: 0o600, flag: "wx" });
  try {
    linkSync(tmp, file);
    return true;
  } catch (e) {
    if (errno(e) !== "EEXIST") throw e;
    return false;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * `<dir>/flush.lock`, holding `<pid>\n<token>`. Every process of every wolf on this den takes it to send or to save a write, so
 * one file is never replayed twice and the hybrid clock never hands out a name twice.
 * Taking it is a hard link of a complete temp file, so a lock is never seen half-written. A lock whose pid is dead, or older
 * than OUTBOX_LOCK_STALE_MS, is stale (one with no readable pid only past LOCK_UNPARSEABLE_STALE_MS). A stale lock is taken over
 * by renaming it to a unique tombstone and checking the tombstone still holds the exact content inspected; if another process
 * has replaced it with a fresh lock meanwhile, that lock is linked back (only if flush.lock is still free) and this one backs off.
 * REMAINING WINDOW: between that rename and the link back, a third process can take the free flush.lock, and the link back then
 * fails, so two holders run at once. It needs three processes inside a few microseconds on a stale lock; the hub's
 * Idempotency-Key store is the backstop (a write sent twice applies once). `hooks.beforeTakeover` runs between the inspection
 * and the takeover (tests interleave a second taker there). Returns a release function, or undefined when held.
 */
export function tryOutboxLock(dir: string, hooks: { beforeTakeover?: () => void } = {}): (() => void) | undefined {
  const file = join(dir, "flush.lock");
  const token = `${process.pid}\n${randomUUID()}\n`;
  for (let round = 0; round < 2; round++) {
    if (linkInto(dir, file, token)) {
      return () => {
        try {
          if (readFileSync(file, "utf8") === token) rmSync(file, { force: true });
        } catch {
          /* already gone or taken over */
        }
      };
    }
    if (round) break;
    let seen: string;
    let age: number;
    try {
      seen = readFileSync(file, "utf8");
      age = Date.now() - statSync(file).mtimeMs;
    } catch (e) {
      if (errno(e) !== "ENOENT") throw e;
      continue; // released between our link and our read: try again
    }
    const first = seen.split("\n")[0] ?? "";
    const pid = /^\d+$/.test(first) ? Number(first) : NaN;
    const stale = Number.isNaN(pid) ? age > LOCK_UNPARSEABLE_STALE_MS : !alive(pid) || age > OUTBOX_LOCK_STALE_MS;
    if (!stale) return undefined;
    hooks.beforeTakeover?.();
    const tomb = join(dir, `.tomb-${process.pid}-${randomUUID()}.tmp`);
    try {
      renameSync(file, tomb);
    } catch (e) {
      if (errno(e) !== "ENOENT") throw e;
      continue; // someone else removed it: try to take it
    }
    let got: string | undefined;
    try {
      got = readFileSync(tomb, "utf8");
    } catch {
      /* unreadable: not the one we inspected */
    }
    if (got === seen) {
      rmSync(tomb, { force: true });
      continue;
    }
    // We moved someone's fresh lock: put it back if flush.lock is still free (link fails with EEXIST otherwise), and back off.
    try {
      linkSync(tomb, file);
    } catch {
      /* taken meanwhile: see REMAINING WINDOW */
    }
    rmSync(tomb, { force: true });
    return undefined;
  }
  return undefined;
}

/** The wolf-facing words for a handoff or an inherited assignee: "; now assigned to alpha" (empty when nothing was reassigned). */
export function handoffText(reassigned: { id: string; from: string | null; to: string }[]): string {
  return reassigned.map((r) => `; now assigned to ${r.to}`).join("");
}

/**
 * The note a create adds when the item did not get the assignee the wolf asked for (a feature's assignee wins). Empty when nothing
 * was asked, the ask was met, or the ask was the wolf's own name and the hub's "now assigned to X" already said it.
 */
export function overrideNote(requested: string | undefined, got: string | undefined, wolf: string, assignedTo?: string): string {
  if (!requested || !got || got === requested) return "";
  if (assignedTo && requested === wolf) return "";
  return `; the feature's assignee ${got} applies, not ${requested}`;
}

export class WorkClient {
  private endpoint: string;
  private token: string;
  private timeoutMs: number;
  private outboxDir: string | undefined;
  /** The wolf this client acts as: sent as X-Wolf so the hub knows which wolf of a multi-wolf host is writing. */
  private wolf: string | undefined;

  /**
   * `outboxDir`: where writes wait while the hub is unreachable (one file per write, sent oldest first with its Idempotency-Key, so a
   * resend never applies twice). Without it a write that cannot reach the hub throws as before.
   */
  /** `wolf`: sent as X-Wolf (shared token); `null`: the token is the wolf's own, send none (decision 0043); absent: WOLF_NAME. */
  constructor(endpoint?: string, token?: string, timeoutMs: number = WORK_TIMEOUT_MS, outboxDir?: string, wolf?: string | null) {
    this.wolf = wolf === null ? undefined : (wolf ?? process.env.WOLF_NAME);
    this.outboxDir = outboxDir;
    this.timeoutMs = timeoutMs;
    this.endpoint = (endpoint ?? process.env.WORK_ENDPOINT ?? "").replace(/\/$/, "");
    this.token = token ?? process.env.WORK_TOKEN ?? "";
  }

  /** The same hub and token with another per-request limit (the default stays WORK_TIMEOUT_MS). */
  withTimeout(ms: number): WorkClient {
    return new WorkClient(this.endpoint, this.token, ms, this.outboxDir, this.wolf ?? null);
  }

  get configured(): boolean {
    return !!(this.endpoint && this.token);
  }

  /**
   * One HTTP attempt. Unreachable = no answer in time, a connection error, 408/429, or a 5xx the hub did not type as a refusal
   * (read-only / permission). Every other non-2xx is an answer: the hub refused the write and will refuse it again.
   */
  private async send(method: string, path: string, body: unknown, key?: string, extraHeaders: Record<string, string> = {}): Promise<Sent> {
    let data: Record<string, unknown>;
    try {
      data = await this.viaSdk(method, path, body, key, extraHeaders);
    } catch (e) {
      if (e instanceof NoSdkOpError) return { ok: false, status: 400, data: { error: e.message, code: "no_sdk_op" } }; // a refusal: never queued, never replayed
      if (e instanceof LocalSdkError || (e instanceof V1ClientError && e.code === "invalid_local")) {
        // The SDK refused the request itself (bad client id, request off the schema): our bug, not a hub outage. Never queued as unreachable.
        warnOnce(`local:${e.message}`, `the request failed locally, not at the hub: ${e.message}`);
        return { ok: false, status: 0, local: true, data: { error: e.message, code: "invalid_local" } };
      }
      if (!(e instanceof V1ClientError)) return { unreachable: true, error: e }; // no answer: a connection error
      if (e.code === "timeout") return { unreachable: true, error: e };
      // No status: the SDK gave up on the answer itself (e.g. malformed). Kept visible as status 0 with the SDK's code, not passed off as a 400.
      const status = e.status ?? 0;
      const code = typeof e.details?.code === "string" ? e.details.code : e.code;
      const typed = code === "work_store_read_only" || code === "work_store_permission_denied";
      if ((status >= 500 && !typed) || status === 408 || status === 429) return { unreachable: true, status, error: e };
      return { ok: false, status, data: { error: e.message, code, ...(e.details ? { details: e.details } : {}) } };
    }
    return { ok: true, data };
  }

  private sdk(key: string | undefined, extra: Record<string, string>) {
    return createV1Client({
      baseUrl: this.endpoint,
      token: this.token,
      client: `wolf-tools/${CLIENT_VERSION}`,
      requestTimeoutMs: this.timeoutMs,
      fetch: (url, init) =>
        fetch(url, {
          ...init,
          headers: {
            ...(init?.headers as Record<string, string> | undefined),
            ...(this.wolf ? { "X-Wolf": this.wolf } : {}),
            ...turnActorHeaders(),
            ...(key ? { "Idempotency-Key": key } : {}),
            ...extra,
          },
        }),
    });
  }

  /**
   * The one hub transport: every call is an SDK op under the wolf's Bearer token (the SDK adds Authorization and the client id).
   * The queued write keeps its (method, path, body) form, so a file saved earlier replays the same. X-Wolf stays as the hub's
   * hint for which wolf of a host is writing, only on the shared WORK_TOKEN (decision 0043); the turn headers and the Idempotency-Key
   * (the SDK only keys POSTs) ride on the SDK's fetch.
   */
  private async viaSdk(method: string, path: string, body: unknown, key: string | undefined, extra: Record<string, string>): Promise<Record<string, unknown>> {
    let api: ReturnType<WorkClient["sdk"]>;
    try {
      api = this.sdk(key, extra);
    } catch (e) {
      throw new LocalSdkError(e instanceof Error ? e.message : String(e));
    }
    const [pathname = "", qs = ""] = path.split("?");
    const [id = "", tail] = pathname.slice(1).split("/");
    const b = body as never;
    const out = async (r: Promise<unknown>) => (await r) as Record<string, unknown>;
    if (!id) {
      if (method === "GET") {
        const q = Object.fromEntries(new URLSearchParams(qs));
        const { domain, ...rest } = q;
        return out(api.work.list({ query: { ...rest, ...(domain ? { workspace: domain } : {}) } as never }));
      }
      return out(api.work.create({ body: b }));
    }
    const p = { path: { id } };
    if (tail === "record") return out(api.work.appendRecord({ ...p, body: b }));
    if (tail === "hold") {
      // The hold routes read the wolf from the BODY ({wolf}), not X-Wolf: with several active wolves on this host an unnamed claim is refused.
      const named = { ...p, ...(this.wolf ? { body: { wolf: this.wolf } } : {}) } as never;
      return out(method === "PUT" ? api.work.hold(named) : api.work.unhold(named));
    }
    if (tail === "requests") return out(api.work.fileRequest({ ...p, body: b }));
    if (tail !== undefined) throw new NoSdkOpError(`no SDK op for ${method} /${id}/${tail}`);
    if (method === "GET") return out(api.work.get(p));
    if (method === "DELETE") return out(api.work.delete(p));
    return out(api.work.update({ ...p, body: b }));
  }

  private pending(): string[] {
    if (!this.outboxDir) return [];
    try {
      return readdirSync(this.outboxDir)
        .filter((f) => QUEUE_FILE.test(f))
        .sort();
    } catch {
      return [];
    }
  }

  /** Writes waiting in the outbox. */
  get queued(): number {
    return this.pending().length;
  }

  /** Move a queued write (and its attempts count) to rejected/. Tolerates a file another holder already moved. */
  private reject(file: string, why: string): void {
    const dir = this.outboxDir!;
    mkdirSync(join(dir, "rejected"), { recursive: true });
    try {
      renameSync(join(dir, file), join(dir, "rejected", file));
    } catch (e) {
      if (errno(e) !== "ENOENT") throw e;
    }
    rmSync(join(dir, `${file}.attempts`), { force: true });
    console.warn(`[work-outbox] a queued write was given up (${file}): ${why.slice(0, 200)}; moved to rejected/`);
  }

  /** Remove temp files of saves that crashed before their rename (never queued, so nothing is lost that was reported queued). */
  private sweepTmp(dir: string): void {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names.filter((x) => x.startsWith(".") && x.endsWith(".tmp"))) {
      try {
        if (Date.now() - statSync(join(dir, n)).mtimeMs > OUTBOX_TMP_STALE_MS) rmSync(join(dir, n), { force: true });
      } catch {
        /* gone meanwhile */
      }
    }
  }

  /**
   * One more 5xx answer on replay; returns the count so far (kept with the time it was last counted in `<file>.attempts`, so it
   * survives a restart). A failure less than OUTBOX_ATTEMPT_SPACING_MS after the last counted one is not counted: a burst of
   * flushes against a hub that fails for a minute must not use up the 20 tries.
   */
  private countAttempt(file: string): number {
    const side = join(this.outboxDir!, `${file}.attempts`);
    let n = 0;
    let t = -Infinity;
    try {
      const o = JSON.parse(readFileSync(side, "utf8")) as { n?: unknown; t?: unknown };
      if (typeof o.n === "number") n = o.n;
      if (typeof o.t === "number") t = o.t;
    } catch {
      /* first, or unreadable: start over */
    }
    const now = Date.now();
    if (now - t < OUTBOX_ATTEMPT_SPACING_MS) return n;
    writeFileSync(side, JSON.stringify({ n: ++n, t: now }), { mode: 0o600 });
    return n;
  }

  /** The hub answered with something other than a 5xx: earlier failures were not the write's fault, so the count starts over. */
  private resetAttempts(file: string): void {
    rmSync(join(this.outboxDir!, `${file}.attempts`), { force: true });
  }

  /**
   * Send saved writes oldest first, until none is left or the hub cannot take one yet (it stays first, so order holds). A write the
   * hub refuses (4xx, read-only, permission) moves to rejected/ and the next one goes. 401 keeps the write: a token fault is fixable.
   * Each write is read, sent and removed under flush.lock, so a second process replays nothing twice; when another holds it, this
   * flush leaves the queue to that one. A write the hub itself fails with a 5xx (500, 501, 505+) OUTBOX_MAX_ATTEMPTS times is moved
   * to rejected/ (tries are counted at least OUTBOX_ATTEMPT_SPACING_MS apart, and any non-5xx answer resets the count); no answer,
   * 408/429 and 502/503/504 (a proxy or gateway in front of a hub that is down) never count.
   */
  async flush(): Promise<void> {
    const dir = this.outboxDir;
    if (!dir || flushingDirs.has(dir)) return;
    if (!this.configured) {
      if (this.pending().length) warnOnce("unconfigured", "queued writes cannot be sent: WORK_ENDPOINT / WORK_TOKEN missing");
      return;
    }
    flushingDirs.add(dir);
    try {
      let swept = false;
      for (;;) {
        let release: (() => void) | undefined;
        try {
          release = tryOutboxLock(dir);
        } catch (e) {
          if (errno(e) === "ENOENT") return; // no outbox dir: nothing was ever queued
          throw e;
        }
        if (!release) return;
        try {
          if (!swept) {
            this.sweepTmp(dir);
            swept = true;
          }
          const f = this.pending()[0];
          if (!f) return;
          let w: QueuedWrite;
          try {
            w = JSON.parse(readFileSync(join(dir, f), "utf8")) as QueuedWrite;
          } catch (e) {
            if (errno(e) === "ENOENT") continue;
            this.reject(f, `unreadable: ${e instanceof Error ? e.message : e}`);
            continue;
          }
          const r = await this.send(w.method, w.path, w.body, w.key, w.ifMatch ? { "If-Match": w.ifMatch, "Wolfpack-Replay": "1" } : {});
          if ("unreachable" in r) {
            const s = r.status ?? 0;
            if (s >= 500 && ![502, 503, 504].includes(s) && this.countAttempt(f) >= OUTBOX_MAX_ATTEMPTS) {
              this.reject(f, `the hub failed it ${OUTBOX_MAX_ATTEMPTS} times (last: ${r.error instanceof Error ? r.error.message : r.error})`);
              continue;
            }
            if (s && s < 500) this.resetAttempts(f); // 408/429: an answer, not a failure of this write
            return;
          }
          if (!r.ok && r.local) return; // already warned in send: keep the write, it is not the write's fault
          if (!r.ok && r.status === 401) {
            warnOnce("401", "the hub answered 401 to a queued write: the Work token is wrong or expired; writes stay queued");
            this.resetAttempts(f);
            return;
          }
          if (r.ok) {
            rmSync(join(dir, f), { force: true });
            rmSync(join(dir, `${f}.attempts`), { force: true });
          } else this.reject(f, String(r.data.error ?? r.data.message ?? r.data.code ?? `HTTP ${r.status}`));
        } finally {
          release();
        }
      }
    } finally {
      flushingDirs.delete(dir);
    }
  }

  /**
   * The name's time: max(now, last + 1), kept in `<dir>/clock`, so it never goes backwards (a clock step, another process) and
   * is unique under the lock. pid and a per-process seq follow it only as a tiebreak for a save made without the lock.
   */
  private stamp(dir: string): string {
    const clock = join(dir, "clock");
    let last = 0;
    try {
      last = Number(readFileSync(clock, "utf8")) || 0;
    } catch {
      /* first save */
    }
    const t = Math.max(Date.now(), last + 1);
    const tmp = join(dir, `.clock-${process.pid}.tmp`);
    writeFileSync(tmp, String(t), { mode: 0o600 });
    renameSync(tmp, clock);
    return `${String(t).padStart(15, "0")}-${String(process.pid).padStart(10, "0")}-${String(seq++ % 1_000_000).padStart(6, "0")}`;
  }

  /**
   * Durable: written to a temp file, fsynced, then renamed into place, under flush.lock (waits up to LOCK_WAIT_MS for a holder
   * sending a write; past that it saves anyway rather than lose the write, ordered by the clock as far as it can see).
   */
  private async enqueue(w: QueuedWrite): Promise<void> {
    const dir = this.outboxDir!;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    let release = tryOutboxLock(dir);
    for (const until = Date.now() + LOCK_WAIT_MS; !release && Date.now() < until; release = tryOutboxLock(dir)) await sleep(25);
    if (!release) console.warn("[work-outbox] flush.lock stayed held; saving a write without it");
    try {
      const name = `${this.stamp(dir)}-${w.key}.json`;
      const tmp = join(dir, `.${w.key}.tmp`);
      const fd = openSync(tmp, "w", 0o600);
      try {
        writeSync(fd, JSON.stringify(w));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, join(dir, name));
    } finally {
      release?.();
    }
  }

  /** Set when a read the hub did not answer was served from the local work copy; task_query appends it so the wolf knows the age. */
  copyNote: string | undefined;
  /** Counts every read answered from the local copy, never reset: callers compare it before and after to know a read was served from the copy. */
  copyServes = 0;

  private fromCopy(path: string): unknown | undefined {
    const view = loadCopy();
    if (!view) return undefined;
    const answer = answerFromCopy(view, path);
    if (answer !== undefined) {
      this.copyNote = copyLine(view);
      this.copyServes++;
    }
    return answer;
  }

  /** The If-Match for a write to one item made while the hub is out of reach: the etag the copy holds for it. */
  private copyIfMatch(method: string, path: string): { ifMatch?: string } {
    if (method !== "PATCH" || !/^\/work-/.test(path)) return {};
    const etag = copyEtag(decodeURIComponent(path.slice(1)));
    return etag ? { ifMatch: etag } : {};
  }

  private async request<T>(method: string, path: string, body?: unknown, direct = false): Promise<T> {
    if (!this.configured) {
      throw new Error("Work API not configured (WORK_ENDPOINT / WORK_TOKEN missing)");
    }
    // `direct`: a write that must reach the hub now (start, release, filing a request): never saved for later.
    const write = method !== "GET" && !!this.outboxDir && !direct;
    // Sent on the live first attempt too: if the hub applies it but the answer is lost (a timeout), the queued resend carries the
    // same key and is not applied twice. Costs the hub one store line per write, bounded by its 7-day expiry.
    const key = write ? randomUUID() : undefined;
    if (write) {
      await this.flush(); // earlier saved writes go first
      // Anything still waiting (the hub is down, or another flush is sending): this write queues behind it, never ahead.
      if (this.pending().length) {
        await this.enqueue({ key: key!, method, path, body, ...this.copyIfMatch(method, path) });
        throw new WorkQueuedError();
      }
    }
    const r = await this.send(method, path, body, key);
    if ("unreachable" in r) {
      if (write) {
        await this.enqueue({ key: key!, method, path, body, ...this.copyIfMatch(method, path) });
        throw new WorkQueuedError();
      }
      const served = this.fromCopy(path);
      if (served !== undefined) return served as T;
      throw r.error;
    }
    if (!r.ok) {
      // The hub's work store is read-only (e.g. a VPS wolf behind a sandboxed hubd): say it in plain words, the model must not retry.
      if (r.data.code === "work_store_read_only") throw new WorkStoreReadOnlyError();
      if (r.data.code === "work_store_permission_denied") throw new WorkStorePermissionError();
      const typed = (r.data.details as { code?: unknown } | undefined)?.code ?? r.data.code;
      const hubSaid = String(r.data.error ?? r.data.message ?? `HTTP ${r.status}`);
      const code = typeof typed === "string" ? typed : undefined;
      const plain = code ? REFUSAL_TEXT[code] : undefined;
      throw new WorkRefusedError(plain ? `${plain} (hub: ${hubSaid})` : hubSaid, code, r.data.details as Record<string, unknown> | undefined, r.status);
    }
    return r.data as T;
  }

  async create(input: CreateWorkInput): Promise<{ id: string; item: WorkItem; assignedTo?: string }> {
    const res = await this.request<{ item: WorkItem; reassigned?: Array<{ id: string; to: string }> }>("POST", "", input);
    const moved = res.reassigned?.find((r) => r.id === res.item.id)?.to; // the hub names a reassignment (a feature's assignee wins) here
    return { id: String(res.item.id), item: res.item, ...(moved ? { assignedTo: moved } : {}) };
  }

  async get(id: string): Promise<WorkItem> {
    const res = await this.request<{ item: WorkItem }>("GET", `/${id}`);
    return res.item;
  }

  copied(id: string): WorkItem | undefined {
    return (this.fromCopy(`/${id}`) as { item?: WorkItem } | undefined)?.item;
  }

  async getShared(id: string): Promise<WorkItem | undefined> {
    if (!sharingWorkReads()) return this.get(id);
    const hub = { endpoint: this.endpoint, token: this.token, perWolf: !this.wolf };
    const r = await fetchWorkItem(id, hub);
    if (r.kind === "ok") return r.item as unknown as WorkItem;
    if (r.kind === "not_found") return undefined;
    if (r.kind === "error" && r.timedOut) return this.copied(id);
    return this.get(id);
  }

  /** Fetch an item along with its materialized body. Body is null when the
   *  work .md hasn't been written yet (freshly created, never committed). */
  async getWithBody(id: string): Promise<{ item: WorkItem; body: string | null }> {
    return this.request<{ item: WorkItem; body: string | null }>("GET", `/${id}`);
  }

  async query(q: WorkQuery = {}): Promise<WorkItem[]> {
    const params = new URLSearchParams();
    if (q.domain) params.set("domain", q.domain);
    if (q.stage) params.set("stage", q.stage);
    if (q.assignee) params.set("assignee", q.assignee);
    if (q.partOf) params.set("partOf", q.partOf);
    const qs = params.toString();
    const res = await this.request<{ items: WorkItem[] }>("GET", qs ? `?${qs}` : "");
    // A reply without an items array must fail loudly: callers treat a missing list as "no items" and decide wrongly.
    if (!res || !Array.isArray(res.items)) throw new Error("Work API list reply has no items array");
    // The hub list has no kind or area filter: those two narrow here.
    return res.items.filter((i) => (!q.kind || i.kind === q.kind) && (!q.area || i.area === q.area));
  }

  async stage(id: string, to: string): Promise<WorkItem> {
    const res = await this.request<{ item: WorkItem }>("PATCH", `/${id}`, { stage: to });
    return res.item;
  }

  /** A progress note is a Record line of kind change (02 section 3). The id is unique per note, so a replay adds nothing but two notes never merge. */
  async note(id: string, text: string): Promise<WorkItem | undefined> {
    const line = {
      at: new Date().toISOString(),
      src: this.wolf || "wolf",
      kind: "change" as const,
      text: text.replace(/\s+/g, " ").trim().slice(0, 240),
      ids: [`note-${randomUUID()}`],
    };
    await this.request("POST", `/${id}/record`, { lines: [line] });
    try {
      return await this.get(id);
    } catch {
      return undefined;
    } // the note is on the Record; only the read-back failed
  }

  /** Start (hold) a unit: assignee-only. A non-assignee is refused with code not_assignee, and the hub files an assign request (details.requestId). Never queued. */
  async start(id: string): Promise<WorkItem> {
    return (await this.request<{ item: WorkItem }>("PUT", `/${id}/hold`, undefined, true)).item;
  }

  /** Release a started unit. Never queued. */
  async release(id: string): Promise<WorkItem> {
    return (await this.request<{ item: WorkItem }>("DELETE", `/${id}/hold`, undefined, true)).item;
  }

  /** File an owner-approval request. Files only; a request already open answers its id with existing: true. Never queued: only a request the hub holds counts. */
  async fileRequest(
    id: string,
    body: { kind: "graduate" | "archive" | "reassign"; preview?: unknown; target?: string },
  ): Promise<{ requestId: string; existing: boolean }> {
    try {
      const res = await this.withTimeout(WORK_TIMEOUT_MS * 5).request<{ request?: { id?: string } }>(
        "POST",
        `/${id}/requests`,
        { ...body, ...(this.wolf ? { wolf: this.wolf } : {}) },
        true,
      );
      if (res.request?.id) return { requestId: res.request.id, existing: false };
      throw new Error("the hub answered without a request id");
    } catch (err) {
      // only the hub's 409 (request_pending) names an already-open request; a request id in any other refusal is just an error
      const rid = err instanceof WorkRefusedError && err.status === 409 ? err.details?.requestId : undefined;
      if (typeof rid === "string") return { requestId: rid, existing: true };
      throw err;
    }
  }

  async retitle(id: string, title: string): Promise<WorkItem> {
    const res = await this.request<{ item: WorkItem }>("PATCH", `/${id}`, { title });
    return res.item;
  }

  async setCriteria(id: string, criteria: string): Promise<WorkItem> {
    const res = await this.request<{ item: WorkItem }>("PATCH", `/${id}`, { successCriteria: criteria });
    return res.item;
  }

  async assign(id: string, assignee: string): Promise<WorkItem> {
    const res = await this.request<{ item: WorkItem }>("PATCH", `/${id}`, { assignee });
    return res.item;
  }

  async move(id: string, to: string): Promise<WorkItem> {
    return (await this.moveReport(id, to)).item;
  }

  /** Move, and report a handoff: a task moved under another wolf's feature is also assigned to that wolf (`reassigned`). */
  async moveReport(id: string, to: string | null): Promise<{ item: WorkItem; reassigned: { id: string; from: string | null; to: string }[] }> {
    const res = await this.request<{ item: WorkItem; reassigned?: { id: string; from: string | null; to: string }[] }>("PATCH", `/${id}`, { moveTo: to });
    return { item: res.item, reassigned: res.reassigned ?? [] };
  }

  async link(id: string, rel: string, target: string): Promise<WorkItem> {
    const res = await this.request<{ item: WorkItem }>("PATCH", `/${id}`, { link: { rel, target } });
    return res.item;
  }

  async unlink(id: string, rel: string, target: string): Promise<WorkItem> {
    const res = await this.request<{ item: WorkItem }>("PATCH", `/${id}`, { unlink: { rel, target } });
    return res.item;
  }

  /** Mark or unmark an initiative as standing (never completes). */
  async setStanding(id: string, standing: boolean): Promise<WorkItem> {
    const res = await this.request<{ item: WorkItem }>("PATCH", `/${id}`, { standing });
    return res.item;
  }

  /** Pin a task to a calendar slot. Pass null to unschedule; schedule.at is ISO 8601 with a zone offset. */
  async schedule(id: string, schedule: { at: string; minutes?: number | null } | null): Promise<WorkItem> {
    const res = await this.request<{ item: WorkItem }>("PATCH", `/${id}`, { schedule });
    return res.item;
  }

  async updateBody(id: string, body: string): Promise<WorkItem> {
    const res = await this.request<{ item: WorkItem }>("PATCH", `/${id}`, { body });
    return res.item;
  }

  /**
   * Replace the body only if the item is still at `ifMatch` (an etag from getWithBody). Sent directly, never through the outbox:
   * a replay later would carry a stale etag. A hub 409 conflict throws WorkConflictError; an unreachable hub throws.
   */
  async updateBodyIfMatch(id: string, body: string, ifMatch: string): Promise<void> {
    if (!this.configured) throw new Error("Work API not configured (WORK_ENDPOINT / WORK_TOKEN missing)");
    const r = await this.send("PATCH", `/${id}`, { body }, undefined, { "If-Match": ifMatch });
    if ("unreachable" in r) throw r.error;
    if (r.ok) return;
    if (r.status === 412 || (r.status === 409 && (r.data.code === "conflict" || r.data.code === "precondition_failed"))) throw new WorkConflictError();
    throw new Error(String(r.data.error ?? r.data.message ?? `HTTP ${r.status}`));
  }

  /**
   * The item and everything under it, depth first. Reads the root with get() and each level with query({ partOf }),
   * siblings in parallel: the unfiltered list is ~1.6 MB / ~4 s on the hub, over the 3 s limit, and grows with every item.
   * Scoped reads stay small however many items exist, so the limit is left alone.
   */
  async getTree(rootId: string): Promise<WorkItem[]> {
    let root: WorkItem;
    try {
      root = await this.get(rootId);
    } catch {
      return [];
    }
    const seen = new Set<string>([rootId]);
    const walk = async (parentId: string): Promise<WorkItem[]> => {
      const kids = (await this.query({ partOf: parentId })).filter((k) => typeof k.id === "string" && !seen.has(k.id));
      for (const k of kids) seen.add(k.id as string);
      const below = await Promise.all(kids.map((k) => walk(k.id as string)));
      return kids.flatMap((k, i) => [k, ...below[i]!]);
    };
    return [root, ...(await walk(rootId))];
  }

  async delete(id: string): Promise<string[]> {
    const res = await this.request<{ deleted: string[] }>("DELETE", `/${id}`);
    return res.deleted;
  }
}

/** The Work API as the Outcomes rollup needs it (both runtimes ship tasks through this). */
function rollupClientFor(client: WorkClient): RollupClient {
  return {
    async query({ ids }) {
      const out = [];
      for (const id of ids ?? []) {
        try {
          const i = await client.get(id);
          out.push({
            id: i.id as string,
            kind: i.kind as string,
            title: i.title,
            partOf: (i.partOf as string | null) ?? null,
            updated: i.updated as string,
            successCriteria: i.successCriteria ?? null,
          });
        } catch {
          /* gone: the rollup treats it as no parent */
        }
      }
      return out;
    },
    async getBody(id) {
      return (await client.getWithBody(id)).body ?? "";
    },
    async getBodyWithEtag(id) {
      const r = await client.getWithBody(id);
      return { body: r.body ?? "", etag: (r as { etag?: string }).etag };
    },
    async updateBody(id, body, opts) {
      if (opts?.ifMatch) await client.updateBodyIfMatch(id, body, opts.ifMatch);
      else await client.updateBody(id, body);
    },
  };
}

/** Ship an item and fold it into its feature's Outcomes. A failed rollup never blocks the ship. */
export async function shipAndRollup(
  client: WorkClient,
  id: string,
  rollup: (client: RollupClient, id: string) => Promise<unknown>,
  onError?: (err: unknown) => void,
): Promise<WorkItem> {
  const item = await client.stage(id, doneStageName());
  try {
    await rollup(rollupClientFor(client), id);
  } catch (err) {
    onError?.(err);
  }
  return item;
}

// ─── task_create dependsOn ───
/**
 * `earlier` holds the ids of the batch items created before this one (undefined for a single create);
 * "$n" resolves only against it. Repeated deps are linked once. Returns one reply fragment per dep.
 */
export async function linkDeps(
  client: { link(id: string, rel: string, target: string): Promise<unknown> },
  id: string,
  deps: string[] | undefined,
  earlier: Array<string | undefined> | undefined,
): Promise<string[]> {
  const out: string[] = [];
  for (const dep of new Set(deps ?? [])) {
    const ref = dep.match(/^\$(\d+)$/);
    let target: string | undefined = dep;
    if (ref) {
      const n = Number(ref[1]);
      const why = !earlier ? "$n refs work only in items" : n >= earlier.length ? "not an earlier item" : !earlier[n] ? "that item failed to create" : "";
      if (why) {
        out.push(`Error: depends on ${dep} not linked (${why})`);
        continue;
      }
      target = earlier![n];
    }
    if (!target) continue;
    try {
      await client.link(id, "depends_on", target);
      out.push(`depends on ${target}`);
    } catch (err) {
      out.push(`Error: depends on ${target} not linked: ${err instanceof Error ? err.message : err}`);
    }
  }
  return out;
}

/** The reply fragment for a created item's dependsOn: "" when it has none, else " (depends on …; Error: …)". */
async function depsSuffix(
  client: Parameters<typeof linkDeps>[0],
  id: string,
  deps: string[] | undefined,
  earlier: Array<string | undefined> | undefined,
): Promise<string> {
  return deps?.length ? ` (${(await linkDeps(client, id, deps, earlier)).join("; ")})` : "";
}

/** A single create's reply with its dependsOn link lines appended (the reply as is when there is nothing to link). */
export async function withDeps<R extends { content: Array<{ text?: unknown }>; isError?: boolean }>(
  client: Parameters<typeof linkDeps>[0],
  res: R,
  deps: string[] | undefined,
): Promise<R | { content: Array<{ type: "text"; text: string }> }> {
  const text = res.content[0].text as string;
  const id = text.match(/^Created: \[([^\]]+)\]/)?.[1];
  if (!id || res.isError || !deps?.length) return res;
  return { content: [{ type: "text", text: `${text}\n${(await linkDeps(client, id, deps, undefined)).join("\n")}` }] };
}

/** One task_create batch entry. */
export type CreateItemArgs = {
  kind: string;
  domain: string;
  title: string;
  assignee?: string;
  partOf?: string;
  dependsOn?: string[];
  successCriteria?: string;
  standing?: boolean;
};

type BatchReply = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

/** task_create items: create in order (a "$n" partOf names an earlier item), one reply line each, linking each item's dependsOn; a failure keeps the earlier items. */
export async function runCreateBatch(
  client: Parameters<typeof linkDeps>[0],
  items: CreateItemArgs[],
  createOne: (raw: CreateItemArgs) => Promise<{ content: Array<{ text?: unknown }>; isError?: boolean }>,
): Promise<BatchReply> {
  const ids: Array<string | undefined> = [];
  const lines: string[] = [];
  for (const [i, raw] of items.entries()) {
    const ref = raw.partOf?.match(/^\$(\d+)$/);
    const parent = ref ? ids[Number(ref[1])] : raw.partOf;
    if (ref && !parent) {
      ids.push(undefined);
      lines.push(`${i + 1}. Error: partOf ${raw.partOf} was not created`);
      continue;
    }
    const res = await createOne({ ...raw, partOf: parent });
    const text = res.content[0].text as string;
    const made = text.match(/^Created: \[([^\]]+)\] (.*)/);
    const earlier = ids.slice();
    ids.push(made?.[1]);
    const ok = made && !res.isError;
    const head = ok ? `${i + 1}. Created ${made[1]} ${made[2]}` : `${i + 1}. ${res.isError ? "Error: " : ""}${text.split("\n")[0]}`;
    lines.push(head + (ok ? await depsSuffix(client, made[1], raw.dependsOn, earlier) : ""));
  }
  return { content: [{ type: "text", text: lines.join("\n") }], isError: lines.every((l) => l.includes(". Error: ")) || undefined };
}
