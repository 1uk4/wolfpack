/**
 * Per-thread usage totals for GET /v1/threads/:id/cost (work-wolfpack-nN6Dwwj). The totals live in memory, so a read is O(1).
 * They are filled from the usage ledger (<dir>/<YYYY-MM>.jsonl) without ever blocking a request on a scan:
 *  - the first read seeds them with one async scan, newest month first, capped at `maxBytes` (older bytes are left out and the
 *    answer says `partial: true`);
 *  - after that `refresh()` (called when an ingest finishes, i.e. after a turn) reads only the bytes appended since the last
 *    read of each file, so the cost is the size of the new rows.
 * Seed and refresh run one at a time on one chain, so a row is never counted twice. A replaced ledger (see `replaced`) reseeds every
 * total under that same chain; a short replacement that keeps the same inode, size and first bytes is a known, low-risk miss. `get` skips rows without a `thread` stamp; `split` does not.
 */
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { usage } from "../adapters/usage.js";
import type { PriceTable, UsageEvent } from "../ports/usage.js";
import type { ThreadCost, ThreadCostSplit } from "@wolfpack/protocol";
import { CostSplit, type SplitOptions } from "./cost/cost-split.js";

const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const CHUNK = 4 * 1024 * 1024;
const DEFAULT_MAX_LINE = 1024 * 1024;
/** Bytes from the file start kept as its fingerprint: a file of the same size, or one rewritten past the old offset, has a different head. */
const HEAD = 128;

/** ino/dev are bigint: a 64-bit inode loses precision as a number. Where the platform reports ino 0 the head check is the only replacement test. */
interface FileInfo {
  name: string;
  size: number;
  ino: bigint;
  dev: bigint;
  mtime: bigint;
}
interface Ident {
  ino: bigint;
  dev: bigint;
  mtime: bigint;
  head: Buffer;
}

interface Acc {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
  usd: number | null;
  apiUsd: number;
  notionalUsd: number;
  otherUsd: number;
  /** A row had no billing tag (written before the split): the split would be wrong, so it is left out. */
  untagged: boolean;
  since?: string;
}

export interface ThreadCostSource {
  get(threadId: string): Promise<ThreadCost>;
  split(threadId: string, workItemId?: string): Promise<ThreadCostSplit>;
  refresh(): Promise<void>;
}

export class ThreadCosts implements ThreadCostSource {
  private readonly totals = new Map<string, Acc>();
  private readonly offsets = new Map<string, number>();
  private readonly idents = new Map<string, Ident>();
  private readonly priceOverride: PriceTable | undefined;
  private partial = false;
  private readonly splits: CostSplit | undefined;
  private seeded = false;
  private chain: Promise<void> = Promise.resolve();

  private readonly maxBytes: number;
  private readonly chunkBytes: number;
  private readonly maxLine: number;
  /** Test hook: replaces fs open so a test can make a read fail. */
  private readonly openFile: typeof open;
  /** Files whose last bytes were an oversize line still unfinished at EOF: the next read drops up to its first newline. */
  private readonly discardOpen = new Set<string>();

  /** `maxBytes` caps the seed read; `maxLineBytes` drops longer lines (usage rows are small); `chunkBytes` is the read size (a yield follows each chunk). Both are options so tests can use small ones. */
  constructor(
    private readonly dir: string,
    opts: {
      maxBytes?: number;
      chunkBytes?: number;
      maxLineBytes?: number;
      open?: typeof open;
      priceOverride?: PriceTable;
      split?: SplitOptions;
    } = {},
  ) {
    this.priceOverride = opts.priceOverride;
    this.splits = opts.split ? new CostSplit(opts.split) : undefined;
    this.openFile = opts.open ?? open;
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    this.chunkBytes = opts.chunkBytes ?? CHUNK;
    this.maxLine = opts.maxLineBytes ?? DEFAULT_MAX_LINE;
  }

  async get(threadId: string): Promise<ThreadCost> {
    await this.run(() => (this.seeded ? Promise.resolve() : this.seed()));
    const a = this.totals.get(threadId);
    return {
      input: a?.input ?? 0,
      output: a?.output ?? 0,
      cacheRead: a?.cacheRead ?? 0,
      cacheWrite: a?.cacheWrite ?? 0,
      calls: a?.calls ?? 0,
      usd: a?.usd ?? null,
      ...(a && !a.untagged ? { apiUsd: a.apiUsd, notionalUsd: a.notionalUsd, otherUsd: a.otherUsd } : {}),
      partial: this.partial,
      ...(a?.since ? { since: a.since } : {}),
    };
  }

  async split(threadId: string, workItemId?: string): Promise<ThreadCostSplit> {
    if (!this.splits) throw new Error("ThreadCosts was built without split options");
    const splits = this.splits;
    let out: ThreadCostSplit | undefined;
    await this.run(async () => {
      if (!this.seeded) await this.seed();
      out = await splits.get(threadId, workItemId, this.partial);
    });
    return out!;
  }

  /** Read the rows appended since the last read. Before the first read this does nothing: the seed will see them. */
  refresh(): Promise<void> {
    return this.run(() => (this.seeded ? this.tail() : Promise.resolve()));
  }

  private run(fn: () => Promise<void>): Promise<void> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => {});
    return next;
  }

  private async files(): Promise<FileInfo[]> {
    let names: string[];
    try {
      names = (await readdir(this.dir)).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort();
    } catch {
      return [];
    }
    const all = await Promise.all(
      names.map(async (name): Promise<FileInfo | null> => {
        try {
          const st = await stat(join(this.dir, name), { bigint: true });
          return { name, size: Number(st.size), ino: st.ino, dev: st.dev, mtime: st.mtimeNs };
        } catch {
          return null; // removed meanwhile
        }
      }),
    );
    return all.filter((f): f is FileInfo => f !== null);
  }

  private async seed(): Promise<void> {
    let budget = this.maxBytes;
    const files = await this.files();
    for (const f of [...files].reverse()) {
      if (budget <= 0) {
        // Over the cap: leave these bytes out and start the tail after them, so a refresh never counts them.
        this.partial = true;
        this.offsets.set(f.name, f.size);
        continue;
      }
      const take = Math.min(f.size, budget);
      budget -= take;
      const from = f.size - take;
      if (from > 0) this.partial = true;
      const used = await this.scan(f, from, f.size, from > 0);
      // The tail starts after the last complete row (a row mid-write is read later). A failed read leaves the offset unset: the next refresh retries.
      if (used !== null) this.offsets.set(f.name, from + used);
      else if (from > 0) this.offsets.set(f.name, from); // unreadable: the tail must not read past the cap
    }
    this.seeded = true;
  }

  /**
   * True when a file already read is no longer the same file: another inode, shorter than the offset, or different head bytes.
   * Rule: same inode, size === offset and same mtime means nothing was written, so the stat is enough (no head read per poll).
   * Otherwise the head is read: the size grew past the offset, or an in-place rewrite of the same length touched the mtime.
   */
  private async replaced(f: FileInfo): Promise<boolean> {
    const id = this.idents.get(f.name);
    const at = this.offsets.get(f.name);
    if (!id || at === undefined) return false;
    if (id.ino !== f.ino || id.dev !== f.dev || f.size < at) return true;
    if ((f.size === at && f.mtime === id.mtime) || id.head.length === 0) return false;
    let fh;
    try {
      fh = await this.openFile(join(this.dir, f.name), "r");
      const buf = Buffer.alloc(id.head.length);
      const r = await fh.read(buf, 0, buf.length, 0);
      return r.bytesRead < buf.length || !buf.equals(id.head);
    } catch {
      return false;
    } finally {
      await fh?.close();
    }
  }

  private async tail(): Promise<void> {
    const files = await this.files();
    if ((await Promise.all(files.map((f) => this.replaced(f)))).some(Boolean)) {
      // Replaced, truncated or rewritten: the totals include rows of the old content, so drop them all and seed again (still on the run chain).
      this.totals.clear();
      this.splits?.clear();
      this.offsets.clear();
      this.idents.clear();
      this.discardOpen.clear();
      this.partial = false;
      await this.seed();
      return;
    }
    for (const f of files) {
      const at = this.offsets.get(f.name) ?? 0;
      if (at >= f.size) continue;
      const used = await this.scan(f, at, f.size, false);
      if (used) this.offsets.set(f.name, at + used); // 0 or null: no complete line yet (a row is mid-write) or unreadable: next refresh
    }
  }

  /**
   * Count the complete lines in [from, to), reading `chunkBytes` at a time and yielding between chunks so wolfd stays responsive.
   * Returns the bytes consumed from `from` through the last newline (a skipped first partial line counts), or null when the file
   * cannot be opened. `skipFirst` drops the first line only when `from` is not on a line boundary. A line longer than `maxLine` is
   * dropped (only a line with no newline within the buffered window counts as longer), so one bad row cannot grow memory without bound or stall later rows. A read error ends the scan early and returns the bytes consumed so far, so offsets always match the rows already counted.
   */
  private async scan(f: FileInfo, from: number, to: number, skipFirst: boolean): Promise<number | null> {
    const name = f.name;
    let fh;
    try {
      fh = await this.openFile(join(this.dir, name), "r");
    } catch {
      return null;
    }
    try {
      // The identity comes from this handle: a file swapped in after the stat is not scanned with the old size, and the head
      // stored below is read from the file the totals came from.
      const hs = await fh.stat({ bigint: true });
      if (hs.ino !== f.ino || hs.dev !== f.dev) return null;
      let first = this.discardOpen.has(name);
      if (skipFirst && from > 0) {
        const one = Buffer.alloc(1);
        const r = await fh.read(one, 0, 1, from - 1);
        first = r.bytesRead === 1 && one[0] !== 10;
      }
      let pos = from;
      let consumed = 0;
      let carry: Buffer = Buffer.alloc(0);
      let discarded = 0;
      let discarding = false;
      while (pos < to) {
        const chunk = Buffer.alloc(Math.min(this.chunkBytes, to - pos));
        let bytesRead: number;
        try {
          bytesRead = (await fh.read(chunk, 0, chunk.length, pos)).bytesRead;
        } catch {
          break; // keep what was counted; the next refresh resumes at the offset
        }
        if (bytesRead === 0) break;
        pos += bytesRead;
        await new Promise<void>((r) => setImmediate(r));
        let buf = Buffer.concat([carry, chunk.subarray(0, bytesRead)]);
        carry = Buffer.alloc(0);
        if (discarding) {
          const idx = buf.indexOf(10);
          if (idx < 0) {
            discarded += buf.length;
            continue;
          }
          consumed += discarded + idx + 1;
          discarded = 0;
          discarding = false;
          buf = buf.subarray(idx + 1);
        }
        const nl = buf.lastIndexOf(10);
        if (nl < 0) {
          if (buf.length > this.maxLine) {
            discarding = true;
            discarded = buf.length;
            first = false;
          } else carry = buf;
          continue;
        }
        let start = 0;
        if (first) {
          start = buf.indexOf(10) + 1;
          first = false;
        }
        if (start < nl) this.addLines(buf.subarray(start, nl).toString("utf8"));
        consumed += nl + 1;
        carry = buf.subarray(nl + 1);
      }
      if (discarding) {
        consumed += discarded;
        this.discardOpen.add(name);
      } // never reread the dropped bytes
      else if (first) this.discardOpen.add(name);
      else this.discardOpen.delete(name);
      await this.stampHead(fh, f, Math.min(from + consumed, HEAD));
      return consumed;
    } finally {
      await fh.close();
    }
  }

  /** Remember the identity and first bytes of the file read through `fh`, as of the offset just reached. */
  private async stampHead(fh: Awaited<ReturnType<typeof open>>, f: FileInfo, len: number): Promise<void> {
    try {
      const head = Buffer.alloc(len);
      const r = len > 0 ? await fh.read(head, 0, len, 0) : { bytesRead: 0 };
      this.idents.set(f.name, { ino: f.ino, dev: f.dev, mtime: f.mtime, head: head.subarray(0, r.bytesRead) });
    } catch {
      this.idents.delete(f.name);
    }
  }

  private addLines(text: string): void {
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = usage().parseEvent(JSON.parse(line), this.priceOverride);
        if (!e) continue;
        this.add(e);
        this.splits?.add(e);
      } catch {
        /* a torn line */
      }
    }
  }

  private add(e: UsageEvent): void {
    if (!e.thread) return;
    const a = this.totals.get(e.thread) ?? {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      calls: 0,
      usd: null,
      apiUsd: 0,
      notionalUsd: 0,
      otherUsd: 0,
      untagged: false,
    };
    a.input += e.input;
    a.output += e.output;
    a.cacheRead += e.cacheRead;
    a.cacheWrite += e.cacheWrite;
    a.calls += 1;
    if (e.billing === undefined) a.untagged = true;
    if (e.costUsd !== undefined) {
      a.usd = (a.usd ?? 0) + e.costUsd;
      if (e.billing === "api") a.apiUsd += e.costUsd;
      else if (e.billing === "subscription") a.notionalUsd += e.costUsd;
      else a.otherUsd += e.costUsd;
    }
    if (!a.since || e.ts < a.since) a.since = e.ts;
    this.totals.set(e.thread, a);
  }
}
