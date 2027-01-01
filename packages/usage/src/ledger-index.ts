// The ledger's ids and `pi` rows, cached per directory so ingest reads only appended bytes. Call only under the ingest lock.
import fs from "node:fs";
import path from "node:path";
import { ledgerFiles } from "./ledger.js";
import { parseUsageEvent, type UsageEvent } from "./usage-log.js";

const CHUNK = 1024 * 1024;
// Bytes compared at the file start and before the read offset, to tell an append from a rewrite.
const PROBE = 256;

type Stamp = Pick<fs.BigIntStats, "dev" | "ino" | "size" | "mtimeNs" | "ctimeNs">;

interface FileRead extends Stamp {
  offset: number;
  head: Buffer;
  tail: Buffer;
  // A last line with no newline yet: counted while there, read again once the file grows.
  partial?: UsageEvent;
}

export interface LedgerIndex {
  empty(): boolean;
  has(id: string): boolean;
  piTimes(key: string): number[];
}

export function twinKey(e: UsageEvent): string {
  return `${e.wolf}|${e.input}|${e.output}|${e.cacheRead}|${e.cacheWrite}`;
}

const unchanged = (a: Stamp, b: Stamp): boolean =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

class Index implements LedgerIndex {
  // A file changed during its read: good for this run only.
  unsettled = false;
  readonly files = new Map<string, FileRead>();
  private readonly ids = new Set<string>();
  private readonly pi = new Map<string, number[]>();

  empty(): boolean {
    return this.ids.size === 0 && ![...this.files.values()].some((f) => f.partial?.id);
  }

  has(id: string): boolean {
    if (this.ids.has(id)) return true;
    for (const f of this.files.values()) if (f.partial?.id === id) return true;
    return false;
  }

  piTimes(key: string): number[] {
    const out = [...(this.pi.get(key) ?? [])];
    for (const { partial: p } of this.files.values()) if (p?.source === "pi" && twinKey(p) === key) out.push(Date.parse(p.ts));
    return out;
  }

  add(line: string): void {
    const e = parseLine(line);
    if (!e) return;
    if (e.id) this.ids.add(e.id);
    if (e.source !== "pi") return;
    const key = twinKey(e);
    const times = this.pi.get(key);
    if (times) times.push(Date.parse(e.ts));
    else this.pi.set(key, [Date.parse(e.ts)]);
  }
}

function parseLine(line: string): UsageEvent | undefined {
  if (!line.trim()) return undefined;
  try {
    return parseUsageEvent(JSON.parse(line));
  } catch {
    return undefined;
  }
}

function readAt(fd: number, from: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  return buf.subarray(0, fs.readSync(fd, buf, 0, length, from));
}

// False: the file is not an append to what was read.
async function readFile(index: Index, dir: string, name: string): Promise<boolean> {
  const file = path.join(dir, name);
  const prev = index.files.get(name);
  const st = fs.statSync(file, { bigint: true });
  const sameFile = prev && prev.dev === st.dev && prev.ino === st.ino;
  if (prev && unchanged(prev, st)) return true;
  if (prev && (!sameFile || st.size <= prev.size)) return false;
  const fd = fs.openSync(file, "r");
  try {
    const from = prev?.offset ?? 0;
    if (prev && !(readAt(fd, 0, prev.head.length).equals(prev.head) && readAt(fd, from - prev.tail.length, prev.tail.length).equals(prev.tail))) {
      return false;
    }
    const size = Number(st.size);
    let pos = from;
    let offset = from;
    let carry: Buffer[] = [];
    while (pos < size) {
      const chunk = readAt(fd, pos, Math.min(CHUNK, size - pos));
      if (chunk.length === 0) break;
      const nl = chunk.lastIndexOf(10);
      if (nl < 0) carry.push(chunk);
      else {
        for (const line of Buffer.concat([...carry, chunk.subarray(0, nl)])
          .toString("utf8")
          .split("\n"))
          index.add(line);
        offset = pos + nl + 1;
        carry = [chunk.subarray(nl + 1)];
      }
      pos += chunk.length;
      if (pos < size) await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const partial = parseLine(Buffer.concat(carry).toString("utf8"));
    const probe = Math.min(offset, PROBE);
    index.files.set(name, {
      dev: st.dev,
      ino: st.ino,
      size: st.size,
      mtimeNs: st.mtimeNs,
      ctimeNs: st.ctimeNs,
      offset,
      head: readAt(fd, 0, probe),
      tail: readAt(fd, offset - probe, probe),
      ...(partial ? { partial } : {}),
    });
    const after = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    if (!after || !unchanged(st, after)) index.unsettled = true;
    return true;
  } finally {
    fs.closeSync(fd);
  }
}

// False: something was removed or rewritten, so the index must be rebuilt.
async function update(index: Index, dir: string): Promise<boolean> {
  const names = ledgerFiles(dir);
  if ([...index.files.keys()].some((name) => !names.includes(name))) return false;
  for (const name of names) if (!(await readFile(index, dir, name))) return false;
  return true;
}

const cache = new Map<string, Index>();

export async function ledgerIndex(dir: string): Promise<LedgerIndex> {
  const key = path.resolve(dir);
  let index = cache.get(key);
  // Dropped until the update finishes, so a failed read never leaves a half-built index behind.
  cache.delete(key);
  if (!index || !(await update(index, dir))) {
    index = new Index();
    await update(index, dir);
  }
  if (!index.unsettled) cache.set(key, index);
  return index;
}
