/**
 * Durable disk outbox of contributions waiting for the hub, plus the receipt writer.
 *
 * The single machine outbox: contribution, work, record and activity items share one directory, one id scheme and enqueue order.
 * One file per item: `<dir>/<ms15>-<seq6>-<id>.json` = OutboxItem (outbox-item.ts). Legacy files {id, wolf, contribution, queuedAt} are migrated in place on load.
 * A 409/412 conflict moves the item to `<dir>/conflicts/` with the hub's answer. Written with write-to-temp, fsync, rename,
 * fsync of the directory, so a crash leaves either the whole item or nothing. An item leaves the outbox only when the hub
 * acknowledges it (accepted or duplicate); a terminal rejection moves it to `<dir>/rejected/` (kept for the operator, never retried).
 * The `id` is the idempotency id: it is generated once at enqueue and survives restarts, so a replay is recognised by the hub.
 */
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { LINK_CONTRIBUTION_MAX_BYTES } from "@wolfpack/protocol";
import { isOutboxItem, type OutboxEnqueue, type OutboxItem } from "./outbox-item.js";

export * from "./outbox-item.js";

export type OutboxErrorCode = "bad_id" | "too_large" | "full" | "id_reused";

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
      try {
        const raw = JSON.parse(readFileSync(join(dir, f), "utf8")) as Record<string, unknown>;
        const m = FILE_RE.exec(f)!;
        if (raw.id !== m[3]) continue; // the id must match the file name before anything is rewritten
        const order = `${m[1]!.slice(2)}-${m[2]}`; // the file name is the truth for order
        let o: OutboxItem | undefined;
        if (isOutboxItem(raw)) o = { ...raw, order };
        else if (typeof raw.wolf === "string" && raw.contribution && typeof raw.contribution === "object") {
          // legacy contribution file: same name (so same order), rewritten in the widened shape
          o = { id: m[3]!, type: "contribution", order, wolf: raw.wolf, method: "POST", path: "/contributions", body: raw.contribution as Record<string, unknown>, idempotencyKey: m[3]!, queuedAt: typeof raw.queuedAt === "string" ? raw.queuedAt : new Date().toISOString() };
          writeFileDurable(join(dir, f), JSON.stringify(o));
        }
        if (o) {
          this.index.set(o.id, { file: f, item: o });
          if (m[1]! + m[2]! > this.last) this.last = m[1]! + m[2]!;
        }
      } catch {
        /* torn or foreign file */
      }
    }
  }

  /** Queue an item durably. Throws OutboxError when it is too large or the outbox is full. */
  enqueue(e: OutboxEnqueue, id: string = randomUUID()): OutboxItem {
    if (!ID_RE.test(id)) throw new OutboxError("bad_id", `bad idempotency id ${JSON.stringify(id.slice(0, 40))}`);
    const max = this.opts.maxItemBytes ?? LINK_CONTRIBUTION_MAX_BYTES;
    const bytes = Buffer.byteLength(JSON.stringify(e.body));
    if (bytes > max) throw new OutboxError("too_large", `item body is ${bytes} bytes; the limit is ${max}`);
    const have = this.index.get(id);
    if (have) {
      const h = have.item;
      if (h.type !== e.type || h.method !== e.method || h.path !== e.path || h.ifMatch !== e.ifMatch || JSON.stringify(h.body) !== JSON.stringify(e.body)) throw new OutboxError("id_reused", `id ${JSON.stringify(id.slice(0, 40))} is already queued with different content`);
      return h;
    }
    if (this.index.size >= (this.opts.maxItems ?? 10_000)) throw new OutboxError("full", `outbox is full (${this.index.size} items)`);
    const ms = Number(this.last.slice(0, 15) || 0);
    const seq = Number(this.last.slice(15) || 0);
    const now = Date.now();
    const [nms, nseq] = now > ms ? [now, 0] : seq + 1 >= 1_000_000 ? [ms + 1, 0] : [ms, seq + 1];
    const msS = String(nms).padStart(15, "0");
    const seqS = String(nseq).padStart(6, "0");
    const item: OutboxItem = { id, type: e.type, order: `${msS.slice(2)}-${seqS}`, wolf: e.wolf, method: e.method, path: e.path, body: e.body, idempotencyKey: e.idempotencyKey ?? id, ...(e.ifMatch ? { ifMatch: e.ifMatch } : {}), queuedAt: new Date(now).toISOString() };
    const file = `${msS}-${seqS}-${id}.json`;
    writeFileDurable(join(this.dir, file), JSON.stringify(item));
    this.last = msS + seqS;
    this.index.set(id, { file, item });
    return item;
  }

  /** The contribution lane. */
  enqueueContribution(wolf: string, contribution: Record<string, unknown>, id?: string): OutboxItem {
    return this.enqueue({ type: "contribution", wolf, method: "POST", path: "/contributions", body: contribution }, id);
  }

  /** Pending items, oldest first. */
  list(): OutboxItem[] {
    return [...this.index.values()].map((e) => e.item);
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
  conflict(id: string, response: { status: number; body: unknown }): void {
    const e = this.index.get(id);
    if (!e) return;
    const dest = join(this.dir, "conflicts");
    mkdirSync(dest, { recursive: true });
    writeFileDurable(join(dest, e.file), JSON.stringify({ ...e.item, conflictedAt: new Date().toISOString(), response }));
    rmSync(join(this.dir, e.file), { force: true });
    fsyncDir(this.dir);
    this.index.delete(id);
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
      if (conflict) outbox.conflict(item.id, response);
      else if (reject) outbox.reject(item.id, `http ${r.status}`);
      else outbox.remove(item.id);
    } catch (e) {
      return block(item, `disk: ${(e as Error).message}`, false);
    }
    done++;
    if (conflict) hooks.onConflict?.(item, response);
    else if (reject) hooks.onRejected?.(item, response);
  }
  return { done };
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
