import { existsSync, readdirSync, readFileSync, statSync, type Stats } from "node:fs";
import { join, sep } from "node:path";
import { contentHash, isSafeSegment, type KbRoots } from "@wolfpack/kb-store/shared";
import { tokens } from "./match.js";

const DOC_CACHE_BYTES = 64 * 1024 * 1024;
const INLINE_MAX = 16;
const SLICE_MS = 10;
const SLICED_ROUNDS = 3;
// A file written this recently can change again without its times moving (coarse clocks), so its text is compared too.
const RACY_MS = 100;

export interface KbDoc {
  domain: string;
  id: string;
  title: string;
  retired: boolean;
  anchored: boolean;
  summary: string;
  sig: string;
  words: Uint32Array;
  titleWords: Uint32Array;
  shingleCount: number;
}

interface Stamp {
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}
interface Slot {
  stamp: Stamp;
  doc?: KbDoc;
  racy?: string;
  bytes: number;
}
interface Generation {
  words: Map<string, number>;
  dirs: Map<string, Map<string, Slot>>;
  wordBytes: number;
  docBytes: number;
  queue: Promise<unknown>;
}

export interface DocCache {
  readonly maxBytes: number;
  gen: Generation;
}
const generation = (): Generation => ({ words: new Map(), dirs: new Map(), wordBytes: 0, docBytes: 0, queue: Promise.resolve() });
export const createDocCache = (maxBytes = DOC_CACHE_BYTES): DocCache => ({ maxBytes, gen: generation() });

const own = (s: string): string => Buffer.from(s, "utf16le").toString("utf16le");

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

function entryText(raw: string, name: string): { title: string; body: string; text: string } {
  const fm = FRONTMATTER.exec(raw);
  const body = fm ? raw.slice(fm[0].length) : raw;
  const t = fm && /^title:\s*(.+)$/m.exec(fm[1]!);
  const title = (t ? t[1]!.trim().replace(/^["']|["']$/g, "") : /^#\s+(.+)$/m.exec(body)?.[1]) || name.replace(/\.md$/, "");
  return { title, body, text: `${title}\n\n${body}` };
}

function summaryOf(raw: string): string {
  const fm = FRONTMATTER.exec(raw);
  const s = fm && /^summary:\s*(.+)$/m.exec(fm[1]!);
  if (s) return s[1]!.trim().replace(/^["']|["']$/g, "");
  const text = (fm ? raw.slice(fm[0].length) : raw).trim();
  const head = text.slice(0, 1000).replace(/\s+/g, " ");
  return (head.length >= 200 ? head : text.replace(/\s+/g, " ")).slice(0, 200);
}

// `shingles(body).size` on word ids; positions are compared word for word, so a hash collision cannot change the count.
function countShingles(w: Uint32Array): number {
  const n = w.length >= 3 ? 3 : 1;
  let bits = 4;
  while (1 << bits < 2 * w.length) bits++;
  const table = new Int32Array(1 << bits);
  let count = 0;
  for (let i = 0; i + n <= w.length; i++) {
    const b = n === 3 ? w[i + 1]! : 0;
    const c = n === 3 ? w[i + 2]! : 0;
    let h = (Math.imul(w[i]!, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35)) >>> (32 - bits);
    for (;;) {
      const j = table[h]! - 1;
      if (j < 0) {
        table[h] = i + 1;
        count++;
        break;
      }
      if (w[j] === w[i] && (n === 1 || (w[j + 1] === b && w[j + 2] === c))) break;
      h = (h + 1) & (table.length - 1);
    }
  }
  return count;
}

function wordId(gen: Generation, word: string): number {
  let id = gen.words.get(word);
  if (id === undefined) {
    id = gen.words.size;
    gen.words.set(own(word), id);
    gen.wordBytes += 64 + 2 * word.length;
  }
  return id;
}

interface File {
  domain: string;
  retired: boolean;
  dir: string;
  name: string;
  stamp: Stamp;
}

function prepare(gen: Generation, f: File): Slot {
  const at = Date.now();
  const raw = readFileSync(join(f.dir, f.name), "utf8");
  const { title, body, text } = entryText(raw, f.name);
  const words = Uint32Array.from(tokens(body), (w) => wordId(gen, w));
  const doc: KbDoc = {
    domain: f.domain,
    id: f.name.replace(/\.md$/, ""),
    title: own(title),
    retired: f.retired,
    anchored: /^---\n[\s\S]*?^anchor:/m.test(raw.slice(0, raw.indexOf("\n---", 4) + 4)),
    summary: own(summaryOf(raw)),
    sig: contentHash(text),
    words,
    titleWords: Uint32Array.from(new Set(tokens(title)), (w) => wordId(gen, w)),
    shingleCount: countShingles(words),
  };
  const bytes = 700 + 4 * (doc.words.length + doc.titleWords.length) + 2 * (doc.title.length + doc.summary.length + f.dir.length);
  return { stamp: f.stamp, doc, bytes, ...(isRacy(f.stamp, at) ? { racy: contentHash(raw) } : {}) };
}

const isRacy = (s: Stamp, at: number): boolean => at - Math.max(s.mtimeMs, s.ctimeMs) < RACY_MS;

function keep(cache: DocCache, gen: Generation, f: File, slot: Slot): void {
  let dir = gen.dirs.get(f.dir);
  if (!dir) gen.dirs.set(f.dir, (dir = new Map()));
  drop(gen, dir, f.name);
  if (gen.docBytes + gen.wordBytes + slot.bytes > cache.maxBytes) return;
  dir.set(f.name, slot);
  gen.docBytes += slot.bytes;
}

function drop(gen: Generation, dir: Map<string, Slot>, name: string): void {
  gen.docBytes -= dir.get(name)?.bytes ?? 0;
  dir.delete(name);
}

function namesIn(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => n.endsWith(".md") && !n.startsWith("."));
  } catch {
    return [];
  }
}

function prune(gen: Generation, dir: string, names: string[]): void {
  const kept = gen.dirs.get(dir);
  if (!kept?.size) return;
  const present = new Set(names);
  for (const name of kept.keys()) if (!present.has(name)) drop(gen, kept, name);
}

function current(slot: Slot | undefined, f: File): Slot | undefined {
  const a = slot?.stamp;
  const b = f.stamp;
  if (!a || a.ino !== b.ino || a.size !== b.size || a.mtimeMs !== b.mtimeMs || a.ctimeMs !== b.ctimeMs) return undefined;
  if (slot.racy === undefined) return slot;
  const at = Date.now();
  try {
    if (contentHash(readFileSync(join(f.dir, f.name), "utf8")) !== slot.racy) return undefined;
  } catch {
    return undefined;
  }
  if (!isRacy(b, at)) slot.racy = undefined;
  return slot;
}

function listFiles(gen: Generation, base: string, domains: string[], includeRetired: boolean): File[] {
  const files: File[] = [];
  const listed = new Set<string>();
  for (const domain of domains) {
    if (!isSafeSegment(domain)) continue; // caller-supplied names: no "..", no separators
    for (const folder of includeRetired ? ["entries", "retired"] : ["entries"]) {
      const dir = join(base, domain, folder);
      const names = namesIn(dir);
      listed.add(dir);
      prune(gen, dir, names);
      for (const name of names) {
        if (folder === "retired" && existsSync(join(base, domain, "entries", name))) continue; // the live entry wins over a retired copy with the same id
        let st: Stats;
        try {
          st = statSync(join(dir, name));
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        const stamp = { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs };
        files.push({ domain, retired: folder === "retired", dir, name, stamp });
      }
    }
  }
  for (const [dir, kept] of gen.dirs) {
    if (listed.has(dir) || !kept.size) continue;
    if (dir.endsWith(`${sep}retired`)) prune(gen, dir, namesIn(dir));
    else if (!existsSync(dir)) prune(gen, dir, []);
  }
  return files;
}

function prepareInto(cache: DocCache, gen: Generation, f: File, local: Map<string, Slot>): Slot {
  let slot: Slot;
  try {
    slot = prepare(gen, f);
    keep(cache, gen, f, slot);
  } catch {
    slot = { stamp: f.stamp, bytes: 0 };
  }
  local.set(join(f.dir, f.name), slot);
  return slot;
}

const lookup = (gen: Generation, f: File, local: Map<string, Slot>): Slot | undefined =>
  current(local.get(join(f.dir, f.name)) ?? gen.dirs.get(f.dir)?.get(f.name), f);

// Steps run one after another, each from its own event loop turn: requests share a preparation and never stack their sync passes.
function queued(gen: Generation, step?: () => Promise<void>): Promise<void> {
  const run = gen.queue.then(() => new Promise((resolve) => setImmediate(resolve))).then(step);
  gen.queue = run.catch(() => undefined);
  return run;
}

async function prepareSliced(cache: DocCache, gen: Generation, files: File[], local: Map<string, Slot>): Promise<void> {
  let until = performance.now() + SLICE_MS;
  for (const f of files) {
    if (lookup(gen, f, local)) continue;
    prepareInto(cache, gen, f, local);
    if (performance.now() < until) continue;
    await new Promise((resolve) => setImmediate(resolve));
    until = performance.now() + SLICE_MS;
  }
}

export interface KbSnapshot {
  docs: KbDoc[];
  words: ReadonlyMap<string, number>;
}

// `docs` is built in one synchronous pass after any slicing: a single point-in-time view.
export async function loadKbSnapshot(roots: Pick<KbRoots, "kbBase">, domains: Iterable<string>, includeRetired: boolean, cache: DocCache): Promise<KbSnapshot> {
  if (cache.gen.wordBytes > cache.maxBytes / 2) cache.gen = generation();
  const gen = cache.gen;
  const base = join(roots.kbBase, "domains");
  const wanted = [...new Set(domains)];
  const local = new Map<string, Slot>();
  for (let round = 0; ; round++) {
    await queued(gen);
    const files = listFiles(gen, base, wanted, includeRetired);
    const slots = files.map((f) => lookup(gen, f, local));
    const stale = files.filter((_, i) => !slots[i]);
    if (stale.length > INLINE_MAX && round < SLICED_ROUNDS) {
      await queued(gen, () => prepareSliced(cache, gen, stale, local));
      continue;
    }
    const docs: KbDoc[] = [];
    files.forEach((f, i) => {
      const doc = (slots[i] ?? prepareInto(cache, gen, f, local)).doc;
      if (doc) docs.push(doc);
    });
    return { docs, words: gen.words };
  }
}

export function readDocText(roots: Pick<KbRoots, "kbBase">, doc: KbDoc, cache: DocCache): string | undefined {
  const name = `${doc.id}.md`;
  const dir = join(roots.kbBase, "domains", doc.domain, doc.retired ? "retired" : "entries");
  try {
    const { text } = entryText(readFileSync(join(dir, name), "utf8"), name);
    if (contentHash(text) === doc.sig) return text;
    const kept = cache.gen.dirs.get(dir);
    if (kept) drop(cache.gen, kept, name);
  } catch {
    return undefined;
  }
  return undefined;
}
