/**
 * Per-thread usage totals for GET /v1/threads/:id/cost (work-wolfpack-nN6Dwwj). The totals live in memory, so a read is O(1).
 * They are filled from the usage ledger (<dir>/<YYYY-MM>.jsonl) without ever blocking a request on a scan:
 *  - the first read seeds them with one async scan, newest month first, capped at `maxBytes` (older bytes are left out and the
 *    answer says `partial: true`);
 *  - after that `refresh()` (called when an ingest finishes, i.e. after a turn) reads only the bytes appended since the last
 *    read of each file, so the cost is the size of the new rows.
 * Seed and refresh run one at a time on one chain, so a row is never counted twice. Rows without a `thread` stamp (older
 * `conv-<id>` rows) are not counted.
 */
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseUsageEvent, type UsageEvent } from "@wolfpack/usage";
import type { ThreadCost } from "@wolfpack/protocol";

const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const REFRESH_CHUNK = 8 * 1024 * 1024;

interface Acc {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
  usd: number | null;
  since?: string;
}

export interface ThreadCostSource {
  get(threadId: string): Promise<ThreadCost>;
  refresh(): Promise<void>;
}

export class ThreadCosts implements ThreadCostSource {
  private readonly totals = new Map<string, Acc>();
  private readonly offsets = new Map<string, number>();
  private partial = false;
  private seeded = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string, private readonly maxBytes = DEFAULT_MAX_BYTES) {}

  async get(threadId: string): Promise<ThreadCost> {
    await this.run(() => (this.seeded ? Promise.resolve() : this.seed()));
    const a = this.totals.get(threadId);
    return {
      input: a?.input ?? 0, output: a?.output ?? 0, cacheRead: a?.cacheRead ?? 0, cacheWrite: a?.cacheWrite ?? 0, calls: a?.calls ?? 0,
      usd: a?.usd ?? null, partial: this.partial, ...(a?.since ? { since: a.since } : {}),
    };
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

  private async files(): Promise<Array<{ name: string; size: number }>> {
    let names: string[];
    try {
      names = (await readdir(this.dir)).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort();
    } catch {
      return [];
    }
    const out: Array<{ name: string; size: number }> = [];
    for (const name of names) {
      try {
        out.push({ name, size: (await stat(join(this.dir, name))).size });
      } catch {
        /* removed meanwhile */
      }
    }
    return out;
  }

  private async seed(): Promise<void> {
    let budget = this.maxBytes;
    const files = await this.files();
    for (const f of [...files].reverse()) {
      if (budget <= 0) {
        this.partial = true;
        continue;
      }
      const take = Math.min(f.size, budget);
      budget -= take;
      const from = f.size - take;
      if (from > 0) this.partial = true;
      this.offsets.set(f.name, f.size);
      await this.readRange(f.name, from, f.size, from > 0);
    }
    this.seeded = true;
  }

  private async tail(): Promise<void> {
    for (const f of await this.files()) {
      let at = this.offsets.get(f.name) ?? 0;
      while (at < f.size) {
        const end = Math.min(f.size, at + REFRESH_CHUNK);
        const used = await this.readRange(f.name, at, end, false);
        if (used === 0) break; // no complete line yet (a row is mid-write): next refresh
        at += used;
        this.offsets.set(f.name, at);
      }
    }
  }

  /** Count the complete lines in [from, to); returns the bytes consumed up to the last newline (the first partial line is skipped when `skipFirst`). */
  private async readRange(name: string, from: number, to: number, skipFirst: boolean): Promise<number> {
    let fh;
    try {
      fh = await open(join(this.dir, name), "r");
    } catch {
      return 0;
    }
    try {
      const buf = Buffer.alloc(to - from);
      const { bytesRead } = await fh.read(buf, 0, buf.length, from);
      const text = buf.subarray(0, bytesRead).toString("utf8");
      const lastNl = text.lastIndexOf("\n");
      if (lastNl < 0) return 0;
      const body = text.slice(0, lastNl);
      const lines = body.split("\n");
      if (skipFirst) lines.shift();
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const e = parseUsageEvent(JSON.parse(line));
          if (e) this.add(e);
        } catch {
          /* a torn line */
        }
      }
      return Buffer.byteLength(body, "utf8") + 1;
    } finally {
      await fh.close();
    }
  }

  private add(e: UsageEvent): void {
    if (!e.thread) return;
    const a = this.totals.get(e.thread) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, usd: null };
    a.input += e.input;
    a.output += e.output;
    a.cacheRead += e.cacheRead;
    a.cacheWrite += e.cacheWrite;
    a.calls += 1;
    if (e.costUsd !== undefined) a.usd = (a.usd ?? 0) + e.costUsd;
    if (!a.since || e.ts < a.since) a.since = e.ts;
    this.totals.set(e.thread, a);
  }
}
