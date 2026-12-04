/**
 * Durable disk outbox of contributions waiting for the hub, plus the receipt writer.
 *
 * The single machine outbox: contribution, work, record and activity items share one directory, one id scheme and enqueue order.
 * Items are the F1c contract shape (outbox-item.ts); `seq` is the order, a per-machine counter that a clock jump cannot reorder.
 * One file per item: `<dir>/<ms15>-<seq6>-<id>.json`. Files written before F12 are migrated on load (outbox-migrate.ts); one that
 * cannot be mapped moves, untouched, to `<dir>/legacy/` and is never dropped.
 * A 409/412 conflict moves the item to `<dir>/conflicts/` with the hub's answer; it is HELD there (re-sent later, see resendHeld) until the owner decides.
 * Written with write-to-temp, fsync, rename,
 * fsync of the directory, so a crash leaves either the whole item or nothing. An item leaves the outbox only when the hub
 * acknowledges it (accepted or duplicate); a terminal rejection moves it to `<dir>/rejected/` (kept for the operator, never retried).
 * The `id` is the Idempotency-Key: it is generated once at enqueue and survives restarts, so a replay is recognised by the hub.
 */
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { LINK_CONTRIBUTION_MAX_BYTES, REPLAY_HEADER, type ContributionQueuedBody } from "@wolfpack/protocol";
import { compareOutbox, idempotencyKeyOf, outboxRefusal, parseStoredItem, type OutboxEnqueue, type OutboxItem } from "./outbox-item.js";
import { migrateLegacyItem } from "./outbox-migrate.js";
import { wireRequestOf } from "./outbox-routes.js";

export * from "./outbox-item.js";

export type OutboxErrorCode = "bad_id" | "too_large" | "full" | "id_reused" | "refused";

/** The hub answers the v1 envelope `{ error: { code, details } }` (decision 0106); the flat body is the legacy shape (delete at F18). */
function errorOf(body: unknown): Record<string, unknown> {
  const b = (body ?? {}) as { error?: unknown };
  return (typeof b.error === "object" && b.error !== null ? b.error : b) as Record<string, unknown>;
}

export class OutboxError extends Error {
  constructor(
    readonly code: OutboxErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

function fsyncDir(dir: string): void {
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    /* some platforms cannot fsync a directory */
  }
}

/** Atomic durable write: temp file, fsync, rename, fsync dir. */
export function writeFileDurable(file: string, data: string): void {
  const dir = join(file, "..");
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${randomUUID()}.tmp`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
  fsyncDir(dir);
}

export const BACKOFF_BASE_MS = 1000;
/** A blocked head is retried at most this often. */
export const BACKOFF_CAP_MS = 5 * 60_000;

const FILE_RE = /^(\d{15})-(\d{6})-(.+)\.json$/;
/** The idempotency id encoded in an outbox file name (exact: the two numeric prefixes are fixed width). */
export const outboxFileId = (file: string): string | undefined => FILE_RE.exec(file)?.[3];

/**
 * The directory is read ONCE at construction; afterwards an in-memory index (id -> file + item) answers list/enqueue/remove, so
 * nothing re-parses the whole outbox per call. This process is the only writer of the directory.
 */
export class Outbox {
  /** Highest `<ms15><seq6>` handed out or loaded; the next is strictly greater, even after a restart or a clock step back. */
  private last = "";
  private index = new Map<string, { file: string; item: OutboxItem }>();
  constructor(
    readonly dir: string,
    private readonly opts: { maxItemBytes?: number; maxItems?: number } = {},
  ) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const f of readdirSync(dir)) if (/^\..*\.tmp$/.test(f)) rmSync(join(dir, f), { force: true }); // leftovers of a crash mid-write
    for (const f of readdirSync(dir).filter((x) => FILE_RE.test(x)).sort()) {
      const loaded = this.loadFile(dir, f, this.seqNext);
      if (!loaded) continue;
      if (this.index.has(loaded.item.id)) {
        this.park(dir, loaded.file, "legacy"); // two files claim one id: keep the second aside
        continue;
      }
      this.index.set(loaded.item.id, loaded);
      const m = FILE_RE.exec(loaded.file)!;
      if (m[1]! + m[2]! > this.last) this.last = m[1]! + m[2]!;
      if (loaded.item.seq >= this.seqNext) this.seqNext = loaded.item.seq + 1;
    }
    // Held items under conflicts/ may also be in an older shape: bring them forward in place.
    const cdir = join(dir, "conflicts");
    let cnames: string[] = [];
    try {
      cnames = readdirSync(cdir).filter((x) => FILE_RE.test(x)).sort();
    } catch {
      /* none */
    }
    for (const f of cnames) this.loadFile(cdir, f, 0);
  }

  /** Next `seq`: one above the highest loaded or handed out. */
  private seqNext = 0;

  private park(dir: string, file: string, folder: string): void {
    try {
      const dest = join(dir, folder);
      mkdirSync(dest, { recursive: true });
      renameSync(join(dir, file), join(dest, file));
    } catch {
      /* the file stays where it is */
    }
  }

  /**
   * Read one file of `dir`: a current item is returned as is; an older shape is rewritten in the contract shape (same position,
   * `seq` assigned in name order); a file that cannot be mapped is moved to `legacy/`. A foreign file (id differs from its name)
   * is left alone.
   */
  private loadFile(dir: string, f: string, seq: number): { file: string; item: OutboxItem } | undefined {
    try {
      const raw = JSON.parse(readFileSync(join(dir, f), "utf8")) as Record<string, unknown>;
      const m = FILE_RE.exec(f)!;
      const cur = parseStoredItem(raw);
      if (cur && cur.id === m[3]) return { file: f, item: cur };
      if (!raw || typeof raw !== "object" || raw.id !== m[3]) return undefined;
      const at = new Date(Number(m[1])).toISOString();
      const mig = migrateLegacyItem(raw, m[3]!, seq, at);
      if (!mig) {
        this.park(dir, f, "legacy");
        return undefined;
      }
      const extras: Record<string, unknown> = {};
      for (const k of ["conflictedAt", "response", "rejectedAt", "reason"]) if (raw[k] !== undefined) extras[k] = raw[k];
      const name = mig.id === m[3] ? f : `${m[1]}-${m[2]}-${mig.id}.json`;
      if (!ID_RE.test(mig.id) || (name !== f && existsSync(join(dir, name)))) {
        this.park(dir, f, "legacy");
        return undefined;
      }
      writeFileDurable(join(dir, name), JSON.stringify({ ...mig, ...extras }));
      if (name !== f) {
        rmSync(join(dir, f), { force: true });
        fsyncDir(dir);
      }
      return { file: name, item: mig };
    } catch {
      return undefined; // torn or foreign file
    }
  }

  /** Queue an item durably. Throws OutboxError when it is too large or the outbox is full. */
  enqueue(e: OutboxEnqueue, id: string = randomUUID()): OutboxItem {
    if (!ID_RE.test(id)) throw new OutboxError("bad_id", `bad idempotency id ${JSON.stringify(id.slice(0, 40))}`);
    const max = this.opts.maxItemBytes ?? LINK_CONTRIBUTION_MAX_BYTES;
    const bytes = Buffer.byteLength(JSON.stringify(e.body ?? null));
    if (bytes > max) throw new OutboxError("too_large", `item body is ${bytes} bytes; the limit is ${max}`);
    const now = Date.now();
    const candidate = { id, type: e.type, enqueuedAt: new Date(now).toISOString(), seq: this.seqNext, method: e.method, path: e.path, ...(e.ifMatch !== undefined ? { ifMatch: e.ifMatch } : {}), body: e.body ?? null };
    // The contract decides what may be queued: no settings, no secrets, only each type's own routes.
    const why = outboxRefusal(candidate);
    if (why) throw new OutboxError("refused", `not a queueable write: ${why}`);
    const have = this.index.get(id);
    if (have) {
      const h = have.item;
      if (h.type !== e.type || h.method !== e.method || h.path !== e.path || h.ifMatch !== e.ifMatch || JSON.stringify(h.body) !== JSON.stringify(e.body ?? null)) throw new OutboxError("id_reused", `id ${JSON.stringify(id.slice(0, 40))} is already queued with different content`);
      return h;
    }
    if (this.index.size >= (this.opts.maxItems ?? 10_000)) throw new OutboxError("full", `outbox is full (${this.index.size} items)`);
    const ms = Number(this.last.slice(0, 15) || 0);
    const sub = Number(this.last.slice(15) || 0);
    const [nms, nsub] = now > ms ? [now, 0] : sub + 1 >= 1_000_000 ? [ms + 1, 0] : [ms, sub + 1];
    const msS = String(nms).padStart(15, "0");
    const subS = String(nsub).padStart(6, "0");
    const item = { ...candidate, ...(e.wolf ? { wolf: e.wolf } : {}) } as OutboxItem;
    const file = `${msS}-${subS}-${id}.json`;
    writeFileDurable(join(this.dir, file), JSON.stringify(item));
    this.last = msS + subS;
    this.seqNext++;
    this.index.set(id, { file, item });
    return item;
  }

  /** The contribution lane. */
  enqueueContribution(wolf: string, contribution: ContributionQueuedBody, id?: string): OutboxItem {
    return this.enqueue({ type: "contribution", wolf, method: "POST", path: "/v1/contributions", body: contribution }, id);
  }

  /** Pending items, oldest first. */
  list(): OutboxItem[] {
    return [...this.index.values()].map((e) => e.item).sort(compareOutbox);
  }

  /** The hub has it: forget the item. */
  remove(id: string): void {
    const e = this.index.get(id);
    if (!e) return;
    rmSync(join(this.dir, e.file), { force: true });
    fsyncDir(this.dir);
    this.index.delete(id);
  }

  /** Terminal rejection: keep the item (with the reason) under rejected/ and stop retrying it. The original goes only once the copy is durable. */
  reject(id: string, reason: string): void {
    const e = this.index.get(id);
    if (!e) return;
    const dest = join(this.dir, "rejected");
    mkdirSync(dest, { recursive: true });
    writeFileDurable(join(dest, e.file), JSON.stringify({ ...e.item, rejectedAt: new Date().toISOString(), reason })); // throws -> original stays
    rmSync(join(this.dir, e.file), { force: true });
    fsyncDir(this.dir);
    this.index.delete(id);
  }

  /** Durably record a failed attempt on a queued item: attempts, lastError, nextAttemptAt (capped exponential backoff). */
  noteFailure(id: string, error: string, nowMs: number = Date.now()): OutboxItem | undefined {
    const e = this.index.get(id);
    if (!e) return undefined;
    const attempts = (e.item.attempts ?? 0) + 1;
    const delay = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.min(attempts - 1, 20));
    const item: OutboxItem = { ...e.item, attempts, lastError: error.slice(0, 500), nextAttemptAt: new Date(nowMs + delay).toISOString() };
    writeFileDurable(join(this.dir, e.file), JSON.stringify(item)); // throws -> the in-memory item is unchanged
    this.index.set(id, { file: e.file, item });
    return item;
  }

  /** 409/412 from the hub: keep the item with the hub's answer under conflicts/ and carry on. The original goes only once the copy is durable. */
  conflict(id: string, response: { status: number; body: unknown }, nowMs: number = Date.now()): void {
    const e = this.index.get(id);
    if (!e) return;
    const dest = join(this.dir, "conflicts");
    mkdirSync(dest, { recursive: true });
    // HELD only when the hub says it raised a needs-you card (code "conflict", details.status "pending"): flushOutbox re-sends it later
    // (nextAttemptAt, capped backoff) until the owner decides. Any other 409/412 is parked here for the operator and never re-sent.
    const d = errorOf(response.body) as { code?: unknown; details?: { status?: unknown; requestId?: unknown } };
    const hold = (d.code === "conflict" || d.code === "precondition_failed") && d.details?.status === "pending" ? { held: { requestId: String(d.details.requestId ?? "") }, attempts: 0, nextAttemptAt: new Date(nowMs + BACKOFF_BASE_MS).toISOString() } : {};
    writeFileDurable(join(dest, e.file), JSON.stringify({ ...e.item, ...hold, conflictedAt: new Date(nowMs).toISOString(), response }));
    rmSync(join(this.dir, e.file), { force: true });
    fsyncDir(this.dir);
    this.index.delete(id);
  }

  /** Items held under conflicts/ (oldest first), with their bookkeeping. Read from disk: the directory is small and only touched on a flush. */
  held(): Array<{ item: OutboxItem; file: string }> {
    const dir = join(this.dir, "conflicts");
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((x) => FILE_RE.test(x)).sort();
    } catch {
      return [];
    }
    const out: Array<{ item: OutboxItem; file: string }> = [];
    for (const f of names) {
      try {
        const item = parseStoredItem(JSON.parse(readFileSync(join(dir, f), "utf8")));
        if (item?.held) out.push({ item, file: f }); // a legacy or non-card file has no `held`: never re-sent
      } catch {
        /* torn or foreign file */
      }
    }
    return out;
  }

  /** The card is still pending (or another transient answer): note the attempt on the held file, with capped backoff. */
  noteHeldAttempt(file: string, error: string, nowMs: number = Date.now()): void {
    const path = join(this.dir, "conflicts", file);
    const cur = JSON.parse(readFileSync(path, "utf8")) as OutboxItem;
    const attempts = (cur.attempts ?? 0) + 1;
    const delay = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.min(attempts, 20));
    writeFileDurable(path, JSON.stringify({ ...cur, attempts, lastError: error.slice(0, 500), nextAttemptAt: new Date(nowMs + delay).toISOString() }));
  }

  /** The held item is decided: `accepted` removes it (keep mine applied), `rejected` moves it to rejected/ (keep theirs, terminal). */
  settleHeld(file: string, outcome: "accepted" | "rejected", reason = "", nowMs: number = Date.now()): void {
    const path = join(this.dir, "conflicts", file);
    if (outcome === "rejected") {
      const dest = join(this.dir, "rejected");
      mkdirSync(dest, { recursive: true });
      writeFileDurable(join(dest, file), JSON.stringify({ ...(JSON.parse(readFileSync(path, "utf8")) as object), rejectedAt: new Date(nowMs).toISOString(), reason }));
    }
    rmSync(path, { force: true });
    fsyncDir(join(this.dir, "conflicts"));
  }

  get size(): number {
    return this.index.size;
  }
}

export interface OutboxSendResult {
  status: number;
  body?: unknown;
}
export interface FlushHooks {
  /** F4-6 hook: the hub answered 409/412 for an item; it is already set aside under conflicts/. */
  onConflict?: (item: OutboxItem, response: { status: number; body: unknown }) => void;
  /** Terminal 4xx other than 409/412 (the item is moved to rejected/). */
  onRejected?: (item: OutboxItem, response: { status: number; body: unknown }) => void;
  /** Types this pass owns. Default: all but `contribution`, which the worker link delivers with its own ack window. */
  types?: readonly OutboxItem["type"][];
  /** Clock, ms. Default Date.now. */
  now?: () => number;
}

/** The head of the queue that stopped the pass. F4-6/F4-8 surface this to the owner ("blocked on <id>"). */
export interface OutboxBlocked {
  id: string;
  type: OutboxItem["type"];
  attempts: number;
  lastError: string;
  nextAttemptAt: string;
}
export interface FlushResult {
  /** Items that left the queue (acked, set aside or rejected) in this pass. */
  done: number;
  /** Held conflict items settled in this pass (kept mine or kept theirs). Absent when none. */
  heldResolved?: number;
  /** Set when the pass stopped before the end of the queue. */
  blocked?: OutboxBlocked;
}

const isTerminal4xx = (s: number) => s >= 400 && s < 500 && s !== 408 && s !== 429 && s !== 409 && s !== 412;

/**
 * Replay items in enqueue order (strict: nothing overtakes a failed item).
 * - 2xx removes; 409/412 sets aside under conflicts/ and goes on; other 4xx (not 408/429) rejects and goes on.
 * - A thrown error, 5xx, 408 or 429 is transient: the attempt, error and a capped exponential nextAttemptAt (1 s .. 5 min) are
 *   written durably on the item and the pass stops with `blocked`. Until nextAttemptAt a later pass sends nothing and reports the same block.
 * - A disk error while removing, setting aside or rejecting also ends the pass cleanly with `blocked` (lastError starts with "disk:").
 *   The item stays queued under the same idempotencyKey, so replaying it later is safe. flushOutbox never throws on I/O.
 * Order is total per transport: contributions stay on the worker link until F15 moves every lane to link frames (13-console.md ~192).
 */
export async function flushOutbox(outbox: Outbox, send: (item: OutboxItem) => Promise<OutboxSendResult>, hooks: FlushHooks = {}): Promise<FlushResult> {
  const types = hooks.types ?? ["work", "record", "activity"];
  const now = hooks.now ?? Date.now;
  let done = 0;
  const heldResolved = await resendHeld(outbox, send, now);
  // A queued write whose target still has a held conflict waits (its order is kept): it must not overtake the held write. Other targets go on.
  const heldPaths = new Set(outbox.held().map((h) => h.item.path));
  const block = (item: OutboxItem, error: string, backoff: boolean): FlushResult => {
    let cur = item;
    if (backoff) {
      try {
        cur = outbox.noteFailure(item.id, error, now()) ?? item;
      } catch {
        /* disk refused the bookkeeping: report from memory */
      }
    }
    return { done, blocked: { id: item.id, type: item.type, attempts: cur.attempts ?? 0, lastError: backoff ? (cur.lastError ?? error) : error, nextAttemptAt: cur.nextAttemptAt ?? new Date(now()).toISOString() } };
  };
  for (const item of outbox.list()) {
    if (!types.includes(item.type)) continue;
    if (heldPaths.has(item.path)) continue;
    if (item.nextAttemptAt && Date.parse(item.nextAttemptAt) > now()) return { done, blocked: { id: item.id, type: item.type, attempts: item.attempts ?? 0, lastError: item.lastError ?? "", nextAttemptAt: item.nextAttemptAt } };
    let r: OutboxSendResult;
    try {
      r = await send(item);
    } catch (e) {
      return block(item, (e as Error).message || "send failed", true);
    }
    const response = { status: r.status, body: r.body ?? null };
    const conflict = r.status === 409 || r.status === 412;
    const reject = isTerminal4xx(r.status);
    if (!(r.status >= 200 && r.status < 300) && !conflict && !reject) return block(item, `http ${r.status}`, true);
    try {
      if (conflict) outbox.conflict(item.id, response, now());
      else if (reject) outbox.reject(item.id, `http ${r.status}`);
      else outbox.remove(item.id);
    } catch (e) {
      return block(item, `disk: ${(e as Error).message}`, false);
    }
    done++;
    if (conflict) hooks.onConflict?.(item, response);
    else if (reject) hooks.onRejected?.(item, response);
  }
  return heldResolved ? { done, heldResolved } : { done };
}

/**
 * Held conflict items (conflicts/): re-sent with the same key, body and If-Match when their backoff is due. They are not part of the ordered
 * queue, so a held item never blocks the head. The hub answers: 2xx = the owner kept mine (removed); 409 `details.status: "rejected"` = kept
 * theirs (terminal, rejected/); another terminal 4xx = rejected/; 409/412 otherwise (card still pending), 5xx, 408, 429 or a thrown error = stays held.
 */
async function resendHeld(outbox: Outbox, send: (item: OutboxItem) => Promise<OutboxSendResult>, now: () => number): Promise<number> {
  let resolved = 0;
  for (const { item, file } of outbox.held()) {
    if (item.nextAttemptAt && Date.parse(item.nextAttemptAt) > now()) continue;
    try {
      let r: OutboxSendResult;
      try {
        r = await send(item);
      } catch (e) {
        outbox.noteHeldAttempt(file, (e as Error).message || "send failed", now());
        continue;
      }
      const answer = (errorOf(r.body) as { details?: { status?: unknown } }).details?.status;
      if (r.status >= 200 && r.status < 300) outbox.settleHeld(file, "accepted", "", now());
      else if ((r.status === 409 || r.status === 412) && answer === "rejected") outbox.settleHeld(file, "rejected", "the owner kept the other version", now());
      else if (isTerminal4xx(r.status)) outbox.settleHeld(file, "rejected", `http ${r.status}`, now());
      else {
        outbox.noteHeldAttempt(file, `http ${r.status}`, now());
        continue;
      }
      resolved++;
    } catch {
      /* disk refused the bookkeeping: the item stays held, a later pass tries again */
    }
  }
  return resolved;
}

export interface HttpSenderOptions {
  hubUrl: string;
  token: string;
  fetch?: typeof fetch;
}

/**
 * The HTTP sender for flushOutbox: item.path under the hub URL, bearer token, the item's Idempotency-Key and If-Match, and
 * `Wolfpack-Replay: 1` (every outbox send is a replay, so a stale If-Match raises a conflict card on the hub instead of a bare 409).
 * A network failure throws (transient).
 */
export function httpOutboxSender(o: HttpSenderOptions): (item: OutboxItem) => Promise<OutboxSendResult> {
  const f = o.fetch ?? fetch;
  return async (item) => {
    const wire = wireRequestOf(item); // the stored path is the contract's; the table says what the hub serves today
    const res = await f(o.hubUrl.replace(/\/+$/, "") + wire.path, {
      method: wire.method,
      headers: { Authorization: `Bearer ${o.token}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKeyOf(item), [REPLAY_HEADER]: "1", ...(item.ifMatch ? { "If-Match": item.ifMatch } : {}) },
      body: wire.body === undefined ? undefined : JSON.stringify(wire.body),
    });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      /* no JSON body */
    }
    return { status: res.status, body };
  };
}

const WOLF_RE = /^[a-z0-9][a-z0-9._-]*$/;
/** `~` joins parent and child in split distill outputs (`<parent>~<child>-<hash>.md`) and the librarian's receipts. No `/`, no leading dot. */
const RECEIPT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._~-]*\.md$/;

/** A receipt that can never be written (bad name): retrying cannot help, so the link acks it after logging once. */
export class PermanentReceiptError extends Error {
  readonly permanent = true;
}

/** Write a receipt where the wolf expects it today: `<kbOps>/receipts/<wolf>/<name>` (kb receiptsDir). Durable and idempotent. */
export function writeReceiptFile(kbOps: string, wolf: string, name: string, content: string): string {
  if (!WOLF_RE.test(wolf)) throw new PermanentReceiptError(`bad wolf name ${JSON.stringify(wolf.slice(0, 40))}`);
  if (!RECEIPT_NAME_RE.test(name)) throw new PermanentReceiptError(`bad receipt file name ${JSON.stringify(name.slice(0, 60))}`);
  const file = join(kbOps, "receipts", wolf, name);
  writeFileDurable(file, content);
  return file;
}
