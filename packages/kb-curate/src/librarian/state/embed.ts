/**
 * embed — the dedicated relevance model. A LOCAL embedding model served by
 * Ollama on the VPS where the librarian runs (NOT a chat LLM, NOT OpenRouter).
 *
 * Vectors are cached by content hash in den-local vectors/ and never synced —
 * fully derived/replayable from entries. Brute-force cosine in memory is the
 * right call at pack scale (hundreds–thousands of entries); no vector DB.
 *
 * Provisioned as part of adding the librarian wolf.
 */
import { join } from "node:path";
import { EMBED, SWEEP } from "@wolfpack/engine";
import { performance } from "node:perf_hooks";
import type { Timings } from "../sweep/timings.js";
import { listEntryFiles, readEntryCached, listDomainDirs, hasEntriesDir } from "@wolfpack/kb-store/store";
import {
  ensureDir,
  removeState,
  writeStateAtomic,
  readState,
  statState,
  appendStateAsync,
  writeStateAtomicAsync,
  readStateAsync,
  statStateAsync,
} from "./curator-state.js";
import { InfraError } from "./backoff.js";
import { createOnnxEmbedFn } from "./embed-onnx.js";
import { entrySummary } from "@wolfpack/kb-store/store";
export { entrySummary };
import { type KbRoots, type Registry, contentHash, vectorsDir, now } from "@wolfpack/kb-store/shared";

import type { Vector, Embedder } from "@wolfpack/kb-core/embedder";
export type { Vector, Embedder };

export interface EmbedConfig {
  /** Ollama base URL — localhost on the VPS where the librarian + Ollama co-reside. */
  baseUrl: string;
  /** Embedding model (pulled during provisioning). */
  model: string;
  /** "ollama" (default) or "onnx": run the model in-process via onnxruntime-node (needs modelDir; no network). */
  provider?: "ollama" | "onnx";
  /** onnx only: directory holding tokenizer.json, tokenizer_config.json and the .onnx file (scripts/fetch-embed-model.mjs). */
  modelDir?: string;
  /** onnx only: onnxruntime intra-op threads (WOLFPACK_EMBED_THREADS). Default 1. */
  threads?: number;
}

/**
 * Resolve config from env with lean local defaults. WOLFPACK_EMBED_PROVIDER=onnx + WOLFPACK_EMBED_MODEL_DIR selects the in-process embedder;
 * WOLFPACK_EMBED_THREADS (a positive integer) sets its onnxruntime intra-op threads, unset means 1.
 */
export function resolveEmbedConfig(): EmbedConfig {
  const threads = Number(process.env.WOLFPACK_EMBED_THREADS);
  const provider = process.env.WOLFPACK_EMBED_PROVIDER === "onnx" ? "onnx" : "ollama";
  return {
    baseUrl: process.env.WOLFPACK_EMBED_URL ?? EMBED.baseUrl,
    model: process.env.WOLFPACK_EMBED_MODEL ?? EMBED.model,
    provider,
    ...(process.env.WOLFPACK_EMBED_MODEL_DIR ? { modelDir: process.env.WOLFPACK_EMBED_MODEL_DIR } : {}),
    // One thread unless configured: in-process inference must not take every core of a small host.
    threads: Number.isInteger(threads) && threads > 0 ? threads : 1,
  };
}

// ── cosine (pure) ────────────────────────────────────────────────────────────

/** Cosine similarity. Vectors are stored normalized → this is a dot product.
 *  Clamp to the mathematical [-1, 1] range: floating-point rounding on
 *  near-identical unit vectors can yield 1.0000000002, which overflows a
 *  placement fit score bounded to [0, 1] and (pre-clamp) hard-failed the whole
 *  contribution. The clamp only removes FP noise — for true unit vectors the
 *  dot product is already in range. */
export function cosine(a: Vector, b: Vector): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot < -1 ? -1 : dot > 1 ? 1 : dot;
}

function normalize(v: Vector): Vector {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n);
  return n > 0 ? v.map((x) => x / n) : v;
}

/** Version of the embedded text scheme (see embedInput). Stored in the cache
 *  meta: bump it whenever embedInput changes what gets embedded, so the next
 *  tick throws the stale vectors away and re-embeds every entry. */
export const EMBED_INPUT_VERSION = 2;

/** nomic-embed-text is trained with task prefixes; other models get none. */
export function isNomicModel(model: string): boolean {
  return /nomic/i.test(model);
}

/**
 * The text a vector is built from: title + summary ONLY (the detail dilutes
 * the subject; the 58-decision eval lifted top-1 from 59% to 87% with this).
 * Entries are "document"s and contributions "query"s; for a nomic model they
 * get the matching `search_document: ` / `search_query: ` prefix (eval config
 * C3), for any other model no prefix. `model` defaults to the configured one.
 */
export function embedInput(parts: { title?: string; summary?: string; role: "document" | "query"; model?: string }): string {
  const model = parts.model ?? resolveEmbedConfig().model;
  const prefix = isNomicModel(model) ? `search_${parts.role}: ` : "";
  const text = [parts.title, parts.summary]
    .map((p) => (p ?? "").trim())
    .filter(Boolean)
    .join("\n");
  return (prefix + text).slice(0, EMBED.inputMaxChars);
}

interface CacheMeta {
  model: string;
  /** EMBED_INPUT_VERSION the vectors were built with (absent on old caches). */
  inputVersion?: number;
  dim: number;
  updated: string;
}

/** The embedder plus the cache upkeep the sweep tick runs. */
export interface CachedEmbedder extends Embedder {
  /** Rewrite the cache keeping only vectors whose hash is in `keep` (atomic).
   *  Returns how many vectors were dropped. */
  compact(keep: Set<string>): number | Promise<number>;
  /** True when the cache file holds far more lines than `live` entries need. */
  shouldCompact(live: number): boolean;
  /** The cached vector for `hash`, or undefined. Never embeds and never touches the network. */
  peek?(hash: string): Vector | undefined;
  /** Resolves once the cache is loaded from disk (a changed file is re-read asynchronously). `peek` is only complete after this. */
  ready?(): Promise<void>;
}

/** Compact once the file holds this many times the live entries, plus slack. */
const COMPACT_RATIO = 2;
const COMPACT_SLACK = 50;

/** A parsed cache.jsonl kept across embedders in this process. It is valid while
 *  the file's mtime and size are unchanged (a writer in another process changes
 *  both); our own appends and compactions refresh it. */
interface LoadedCache {
  mtimeMs: number;
  size: number;
  model: string;
  vectors: Map<string, Vector>;
  /** Lines in the file, duplicates included. */
  lines: number;
  /** Serialises disk work (reload, append, compact) so they never interleave. */
  queue: Promise<void>;
  /** The file was read or written by us at this stamp: a different stamp means someone else changed it. */
  loaded: boolean;
  /** Hashes set in memory whose append is still queued: a reload must keep them. */
  pending: Set<string>;
  /** The file held unparseable lines (crash mid-append): the next compact rewrites it clean. */
  dirty: boolean;
  /** The file does not end in a newline: the next append starts with one so it is not glued to a half line. */
  needsNewline: boolean;
}
const loadedCaches = new Map<string, LoadedCache>();

const statCache = statState;

export function createEmbedder(roots: KbRoots, config: EmbedConfig = resolveEmbedConfig()): CachedEmbedder {
  const onnx = config.provider === "onnx";
  // ONNX vectors differ slightly from Ollama GGUF ones: never mix them in one cache.
  const cacheModel = onnx ? `${config.model}+onnx` : config.model;
  const dir = vectorsDir(roots);
  const metaPath = join(dir, "meta.json");
  const cachePath = join(dir, "cache.jsonl");
  ensureDir(dir);

  // Load cache — but only if it was built with the SAME model and embedded-text
  // scheme. Mixing vectors across either makes cosine meaningless, so a change
  // of model or EMBED_INPUT_VERSION = full rebuild.
  const metaText = readState(metaPath);
  let meta: CacheMeta | null = metaText !== null ? (JSON.parse(metaText) as CacheMeta) : null;

  if (meta && (meta.model !== cacheModel || meta.inputVersion !== EMBED_INPUT_VERSION)) {
    removeState(cachePath);
    loadedCaches.delete(cachePath);
    meta = null;
  }

  let state = loadedCaches.get(cachePath);
  // One state (and one write queue) per file. A different model means the file was just discarded above, so the shared state is reset in place rather than a second queue made on the same file.
  if (!state) {
    state = {
      mtimeMs: 0,
      size: 0,
      model: cacheModel,
      vectors: new Map(),
      lines: 0,
      queue: Promise.resolve(),
      loaded: false,
      pending: new Set(),
      dirty: false,
      needsNewline: false,
    };
    loadedCaches.set(cachePath, state);
  } else if (state.model !== cacheModel) {
    // The old embedder keeps its own (now stale) state and Map. The new state's queue starts after the old one drains, and a stale append is skipped, so no old-model vector reaches the new file.
    const old = state;
    state = {
      mtimeMs: 0,
      size: 0,
      model: cacheModel,
      vectors: new Map(),
      lines: 0,
      queue: old.queue,
      loaded: false,
      pending: new Set(),
      dirty: false,
      needsNewline: false,
    };
    loadedCaches.set(cachePath, state);
  }
  const st0 = state;
  const cache = st0.vectors;

  /** Run `fn` after every earlier disk operation on this cache. */
  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = st0.queue.then(fn);
    st0.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Re-stamp the memo after we changed the file ourselves. */
  async function refreshStamp(): Promise<void> {
    const now = await statStateAsync(cachePath);
    if (now) Object.assign(st0, now);
  }

  /** Re-read the file when its stamp is not the one we last wrote or read (async, yielding). */
  async function reloadIfChanged(): Promise<void> {
    const st = await statStateAsync(cachePath);
    if (!st) {
      if (!st0.loaded) st0.loaded = true;
      return;
    }
    if (st0.loaded && st0.mtimeMs === st.mtimeMs && st0.size === st.size) return;
    const text = (await readStateAsync(cachePath)) ?? "";
    const vectors = new Map<string, Vector>();
    let lines = 0;
    let bad = 0;
    let pos = 0;
    let sinceYield = 0;
    while (pos < text.length) {
      let end = text.indexOf("\n", pos);
      if (end < 0) end = text.length;
      const line = text.slice(pos, end);
      pos = end + 1;
      if (!line.trim()) continue;
      try {
        const { hash, vec } = JSON.parse(line) as { hash: string; vec: Vector };
        if (typeof hash !== "string" || !Array.isArray(vec)) throw new Error("bad record");
        vectors.set(hash, vec);
      } catch {
        bad++;
      }
      lines++;
      if (++sinceYield >= 100) {
        sinceYield = 0;
        await yieldToLoop();
      }
    }
    // Build from the file, then keep vectors embedded but not yet appended (their append is queued).
    const mine = [...st0.pending].filter((h) => cache.has(h) && !vectors.has(h)).map((h) => [h, cache.get(h)!] as const);
    cache.clear();
    for (const [h, v] of vectors) cache.set(h, v);
    for (const [h, v] of mine) cache.set(h, v);
    Object.assign(st0, st, { lines, loaded: true, dirty: bad > 0, needsNewline: text.length > 0 && !text.endsWith("\n") });
  }
  const readyP = (): Promise<void> => enqueue(reloadIfChanged);
  // Start loading now; embed/compact/ready wait on the same queue.
  void readyP().catch(() => undefined);

  // Built once; a failure (missing files or packages) is kept too, so each embed doesn't retry the import.
  // A new embedder (new config) tries again.
  let onnxFn: Promise<(text: string) => Promise<number[]>> | undefined;
  async function callOnnx(text: string): Promise<Vector> {
    if (!config.modelDir) throw new InfraError("WOLFPACK_EMBED_PROVIDER=onnx needs WOLFPACK_EMBED_MODEL_DIR (run scripts/fetch-embed-model.mjs <dir>)");
    onnxFn ??= createOnnxEmbedFn({ modelDir: config.modelDir, ...(config.threads ? { threads: config.threads } : {}) });
    try {
      const fn = await onnxFn;
      return normalize(await fn(text));
    } catch (err) {
      throw err instanceof InfraError ? err : new InfraError(`ONNX embedder failed: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
  }

  async function callOllama(text: string): Promise<Vector> {
    let res: Response;
    try {
      res = await fetch(`${config.baseUrl}/api/embeddings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: config.model, prompt: text, keep_alive: SWEEP.embedKeepAlive }),
        signal: AbortSignal.timeout(SWEEP.embedTimeoutMs),
      });
    } catch (err) {
      const why =
        err instanceof Error && err.name === "TimeoutError"
          ? `timed out after ${Math.round(SWEEP.embedTimeoutMs / 1000)}s`
          : `unreachable (${err instanceof Error ? err.message : String(err)})`;
      throw new InfraError(`Ollama ${why}`, { cause: err });
    }
    if (!res.ok) {
      const msg = `Ollama embeddings failed (${res.status}): ${await res.text()}`;
      // Server-side trouble or a missing model is not the contribution's fault.
      if (res.status >= 500 || [404, 408, 429].includes(res.status)) throw new InfraError(msg);
      throw new Error(msg);
    }
    const json = (await res.json()) as { embedding?: number[] };
    if (!json.embedding || json.embedding.length === 0) {
      throw new InfraError("Ollama returned no embedding — is the model pulled?");
    }
    return normalize(json.embedding);
  }

  return {
    async embed(text: string, hash: string): Promise<Vector> {
      await readyP();
      const cached = cache.get(hash);
      if (cached) return cached;

      const vec = await (onnx ? callOnnx(text) : callOllama(text));
      st0.pending.add(hash);
      cache.set(hash, vec);

      // Persist incrementally (append the vector) + keep meta current; disk work is queued behind any compact.
      try {
        await enqueue(async () => {
          if (loadedCaches.get(cachePath) !== st0) return; // a newer embedder (other model) owns the file now
          const prefix = st0.needsNewline ? "\n" : "";
          await appendStateAsync(cachePath, prefix + JSON.stringify({ hash, vec }) + "\n");
          st0.needsNewline = false;
          st0.pending.delete(hash);
          st0.lines++;
          await refreshStamp();
        });
      } catch (err) {
        // The vector never reached the file: forget it so a later embed retries and the line count stays true.
        st0.pending.delete(hash);
        cache.delete(hash);
        throw err;
      }
      // The meta file is rewritten only when its identity changed (first vector, new dim); `updated` is not worth a write per vector.
      if (!meta || meta.dim !== vec.length) {
        const next: CacheMeta = { model: cacheModel, inputVersion: EMBED_INPUT_VERSION, dim: vec.length, updated: now() };
        await writeStateAtomicAsync(metaPath, JSON.stringify(next, null, 2));
        meta = next;
      }
      return vec;
    },

    compact(keep: Set<string>): Promise<number> {
      return enqueue(async () => {
        // Another process may append while we build the string; a changed stamp before the rename means redo from a fresh reload.
        // (A write landing between that check and the rename is still lost: the window is two syscalls, and the cache is derived data that is re-embedded.)
        for (let attempt = 0; ; attempt++) {
          await reloadIfChanged();
          const snapshot = [...cache.keys()].filter((h) => !st0.pending.has(h));
          const kept: [string, Vector][] = [];
          for (const h of snapshot) if (keep.has(h)) kept.push([h, cache.get(h)!]);
          const dropped = snapshot.length - kept.length;
          if (dropped === 0 && st0.lines === cache.size - st0.pending.size && !st0.dirty) return 0;
          const chunks: string[] = [];
          for (let i = 0; i < kept.length; i += 100) {
            chunks.push(
              kept
                .slice(i, i + 100)
                .map(([h, v]) => JSON.stringify({ hash: h, vec: v }) + "\n")
                .join(""),
            );
            await yieldToLoop();
          }
          const now = await statStateAsync(cachePath);
          if (attempt < 3 && now && (now.mtimeMs !== st0.mtimeMs || now.size !== st0.size)) continue;
          await writeStateAtomicAsync(cachePath, chunks.join(""));
          const keptSet = new Set(kept.map(([h]) => h));
          for (const h of snapshot) if (!keptSet.has(h)) cache.delete(h);
          st0.lines = kept.length;
          st0.dirty = false;
          st0.needsNewline = false;
          await refreshStamp();
          return dropped;
        }
      });
    },

    ready: readyP,

    peek(hash: string): Vector | undefined {
      return cache.get(hash);
    },

    shouldCompact(live: number): boolean {
      return state.lines > live * COMPACT_RATIO + COMPACT_SLACK;
    },
  };
}

// ── entry-vector index (for routing) ─────────────────────────────────────────

export interface EntryVector {
  entryId: string;
  canonicalId: string;
  domain: string;
  vector: Vector;
}

interface ScannedEntry {
  id: string;
  domain: string;
  text: string;
  hash: string;
  /** Sits under another entry (frontmatter `group:`). */
  grouped: boolean;
}

const YIELD_EVERY = 25;
const yieldToLoop = () => new Promise<void>((r) => setImmediate(r));

/** Every curated entry in kb-base with the text its vector is cached under. */
function* scanEntries(roots: KbRoots, model: string): Generator<ScannedEntry> {
  const domainsRoot = join(roots.kbBase, "domains");
  for (const domain of listDomainDirs(roots)) {
    const entriesDir = join(domainsRoot, domain, "entries");
    if (!hasEntriesDir(roots, domain)) continue;
    for (const file of listEntryFiles(entriesDir)) {
      // A concurrent admin op (retire, split-fat) can delete an entry file
      // between this readdir snapshot and the readFileSync. Treat vanished
      // entries as benignly skipped — they are not in the registry anymore
      // either, so the vector set would exclude them on the next tick anyway.
      const cached = readEntryCached(join(entriesDir, file));
      if (!cached) continue;
      const fields = cached.fields;
      const text = embedInput({
        title: String(fields.title ?? ""),
        summary: cached.summary(),
        role: "document",
        model,
      });
      yield {
        id: String(fields.id ?? file.replace(/\.md$/, "")),
        domain: String(fields.domain ?? domain),
        text,
        hash: contentHash(text),
        grouped: !!cached.group(),
      };
    }
  }
}

/** Cache keys of the entries on disk now (no embedding): what a compaction keeps. */
export function currentEntryHashes(roots: KbRoots, model: string = resolveEmbedConfig().model): Set<string> {
  return new Set([...scanEntries(roots, model)].map((e) => e.hash));
}

/** currentEntryHashes that yields to the event loop every YIELD_EVERY entries (the tick calls this one). */
export async function currentEntryHashesAsync(roots: KbRoots, model: string = resolveEmbedConfig().model): Promise<Set<string>> {
  const out = new Set<string>();
  let n = 0;
  for (const e of scanEntries(roots, model)) {
    out.add(e.hash);
    if (++n % YIELD_EVERY === 0) await yieldToLoop();
  }
  return out;
}

/**
 * Build the entry-vector index the librarian routes against. Scans every curated entry
 * in kb-base, embeds a consistent text shape (cached by hash), and tags each
 * with its canonical topic from the registry.
 */
export async function buildEntryVectors(
  roots: KbRoots,
  reg: Registry,
  embedder: Embedder,
  model: string = resolveEmbedConfig().model,
  timings?: Timings,
  /** Use only vectors already in the cache (`embedder.peek`); an entry with none is skipped, never embedded. */
  cacheOnly = false,
): Promise<EntryVector[]> {
  // entryId → canonicalId lookup from the registry.
  const canonicalOf = new Map<string, string>();
  for (const topic of reg.values()) {
    for (const id of topic.entries) canonicalOf.set(id, topic.canonicalId);
  }

  // peek() serves from memory: wait for the (async) cache load first.
  if (cacheOnly) await (embedder as Partial<CachedEmbedder>).ready?.();
  const out: EntryVector[] = [];
  const it = scanEntries(roots, model);
  let scanned = 0;
  for (;;) {
    // Let timers, /healthz and the watchdog ping run every 25 entries (the scan is read-only; no lock is held here).
    // A hub commit can land during this yield, so one scan may see a mix of old and new entries. That only affects placement
    // quality (the vectors are advisory), not correctness; a rebuild uses pause(), which waits for the tick to finish.
    if (scanned++ % YIELD_EVERY === YIELD_EVERY - 1) await yieldToLoop();
    const t0 = performance.now();
    const n = it.next();
    timings?.add("scan", performance.now() - t0);
    if (n.done) break;
    const e = n.value;
    // A grouped entry follows its holder's section: it takes no part in
    // similarity placement, so it is neither embedded nor vectored.
    if (e.grouped) continue;
    if (cacheOnly) {
      const cached = (embedder as Partial<CachedEmbedder>).peek?.(e.hash);
      if (cached) out.push({ entryId: e.id, canonicalId: canonicalOf.get(e.id) ?? "", domain: e.domain, vector: cached });
      continue;
    }
    out.push({
      entryId: e.id,
      canonicalId: canonicalOf.get(e.id) ?? "",
      domain: e.domain,
      vector: await embedder.embed(e.text, e.hash),
    });
  }
  return out;
}
