/**
 * The usage ledger: an append-only record of every model call ever ingested,
 * at ~/.wolfpack/usage/<YYYY-MM>.jsonl. It outlives the sources — deleting a
 * pi session or a durable store never shrinks history. Every event has an id;
 * ingest appends only ids the ledger doesn't hold yet.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PriceTable } from "./price-table.js";
import { parseUsageEvent, type UsageEvent } from "./usage-log.js";

/** The ledger directory: WOLFPACK_USAGE_DIR when set, else ~/.wolfpack/usage. wolfd, workerd and the CLI all use it. */
export function defaultLedgerDir(env: NodeJS.ProcessEnv = process.env): string {
  const set = env.WOLFPACK_USAGE_DIR?.trim();
  if (set) return set;
  return path.join(os.homedir(), ".wolfpack", "usage");
}

export function ledgerFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f))
      .sort();
  } catch {
    return [];
  }
}

/** Read the ledger. With `since`, months wholly before it are skipped. `override` prices restated rows. */
export function readLedger(dir: string, since?: Date, override?: PriceTable): UsageEvent[] {
  const fromMonth = since ? since.toISOString().slice(0, 7) : undefined;
  const out: UsageEvent[] = [];
  for (const f of ledgerFiles(dir)) {
    if (fromMonth && f.slice(0, 7) < fromMonth) continue;
    for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = parseUsageEvent(JSON.parse(line), override);
        if (e) out.push(e);
      } catch {
        /* a torn line */
      }
    }
  }
  return out;
}

/** Every id in the ledger. */
export function ledgerIds(dir: string): Set<string> {
  const ids = new Set<string>();
  for (const e of readLedger(dir)) if (e.id) ids.add(e.id);
  return ids;
}

function endsMidLine(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const fd = fs.openSync(file, "r");
  try {
    const { size } = fs.fstatSync(fd);
    const last = Buffer.alloc(1);
    return size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
  } finally {
    fs.closeSync(fd);
  }
}

/** Append events to their month files (by ts, UTC — the engine log's convention). */
export function appendLedger(dir: string, events: UsageEvent[]): void {
  const byMonth = new Map<string, string[]>();
  for (const e of events) {
    const month = e.ts.slice(0, 7);
    const lines = byMonth.get(month) ?? [];
    lines.push(JSON.stringify(e));
    byMonth.set(month, lines);
  }
  if (byMonth.size === 0) return;
  fs.mkdirSync(dir, { recursive: true });
  for (const [month, lines] of byMonth) {
    const file = path.join(dir, `${month}.jsonl`);
    fs.appendFileSync(file, (endsMidLine(file) ? "\n" : "") + lines.join("\n") + "\n");
  }
}
