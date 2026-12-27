import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildEntryVectors, createEmbedder, currentEntryHashes, embedInput, entrySummary, resolveEmbedConfig, EMBED_INPUT_VERSION } from "./embed.js";
import { InfraError } from "./backoff.js";
import { contentHash, vectorsDir, type KbRoots } from "@wolfpack/kb-store/shared";

describe("vector cache", () => {
  let base: string;
  let roots: KbRoots;
  let fetchMock: ReturnType<typeof vi.fn>;
  const cacheFile = () => join(vectorsDir(roots), "cache.jsonl");
  const lines = () =>
    readFileSync(cacheFile(), "utf-8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { hash: string });

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-embed-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ embedding: [1, 0, 0] })));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(base, { recursive: true, force: true });
  });

  it("a cache-only vector build returns cached entries and skips the rest without calling the model", async () => {
    const dir = join(roots.kbBase, "domains", "d", "entries");
    mkdirSync(dir, { recursive: true });
    for (const id of ["e1", "e2"]) writeFileSync(join(dir, id + ".md"), "---\nid: " + id + "\ndomain: d\ntitle: T " + id + "\n---\nbody " + id + "\n");
    const e = createEmbedder(roots);
    const model = resolveEmbedConfig().model;
    await buildEntryVectors(roots, new Map(), e, model); // embeds both (one fetch each)
    writeFileSync(join(dir, "e2.md"), "---\nid: e2\ndomain: d\ntitle: Other title\n---\nbody e2\n"); // no cached vector for this text now
    fetchMock.mockClear();
    const got = await buildEntryVectors(roots, new Map(), e, model, undefined, true);
    expect(got.map((v) => v.entryId)).toEqual(["e1"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("compact keeps only the listed hashes, rewrites the file atomically, and prunes memory", async () => {
    const e = createEmbedder(roots);
    for (const h of ["a", "b", "c"]) await e.embed(h, h);
    expect(lines().map((l) => l.hash)).toEqual(["a", "b", "c"]);

    expect(await e.compact(new Set(["b"]))).toBe(2);
    expect(lines().map((l) => l.hash)).toEqual(["b"]);
    expect(readdirSync(vectorsDir(roots)).filter((f) => f.includes(".tmp"))).toEqual([]);

    // b is still cached; a was dropped and is embedded again.
    fetchMock.mockClear();
    await e.embed("b", "b");
    expect(fetchMock).not.toHaveBeenCalled();
    await e.embed("a", "a");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks ollama to keep the model loaded for 5m between curator ticks", async () => {
    await createEmbedder(roots).embed("k", "k");
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body) as { keep_alive?: string };
    expect(body.keep_alive).toBe("5m");
  });

  it("shouldCompact fires once the file holds over twice the live entries plus slack", async () => {
    const e = createEmbedder(roots);
    for (let i = 0; i < 60; i++) await e.embed(`t${i}`, `h${i}`);
    expect(e.shouldCompact(40)).toBe(false); // 60 <= 2*40 + 50
    expect(e.shouldCompact(4)).toBe(true); // 60 > 2*4 + 50
  });

  it("appends after a compaction keep the file consistent", async () => {
    const e = createEmbedder(roots);
    await e.embed("a", "a");
    await e.embed("b", "b");
    await e.compact(new Set(["a"]));
    await e.embed("c", "c");
    expect(lines().map((l) => l.hash)).toEqual(["a", "c"]);
    expect(await createEmbedder(roots).compact(new Set(["a", "c"]))).toBe(0);
  });

  it("a cache another writer changed is re-read, not served from memory", async () => {
    const e1 = createEmbedder(roots);
    await e1.embed("a", "a");
    createEmbedder(roots); // memoised load
    writeFileSync(cacheFile(), JSON.stringify({ hash: "z", vec: [0, 0, 1] }) + "\n" + JSON.stringify({ hash: "y", vec: [0, 1, 0] }) + "\n");
    fetchMock.mockClear();
    const e3 = createEmbedder(roots);
    expect(await e3.embed("zz", "z")).toEqual([0, 0, 1]);
    expect(fetchMock).not.toHaveBeenCalled();
    await e3.embed("a", "a"); // no longer cached
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a vector embedded while a compact runs survives it, in memory and on disk", async () => {
    const e = createEmbedder(roots);
    for (const h of ["a", "b"]) await e.embed(h, h);
    const compacting = e.compact(new Set(["a"]));
    const late = e.embed("c", "c");
    await Promise.all([compacting, late]);
    expect(lines().map((l) => l.hash)).toEqual(["a", "c"]);
    fetchMock.mockClear();
    await e.embed("c", "c");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("our own appends do not trigger a re-read of the file, and peek works after ready()", async () => {
    const e1 = createEmbedder(roots);
    await e1.embed("a", "a");
    // Corrupt-but-same-stamp is impossible, so prove no reparse by planting a vector only in memory: it must still be served.
    const e2 = createEmbedder(roots);
    await e2.embed("b", "b");
    await e1.ready!();
    expect(e1.peek!("b")).toEqual(e2.peek!("b"));
    expect(e1.peek!("b")).toBeDefined();
    expect(lines().map((l) => l.hash)).toEqual(["a", "b"]);
  });

  it("peek before the first load completes is served after awaiting ready()", async () => {
    mkdirSync(vectorsDir(roots), { recursive: true });
    writeFileSync(cacheFile(), JSON.stringify({ hash: "z", vec: [0, 0, 1] }) + "\n");
    const e = createEmbedder(roots);
    await e.ready!();
    expect(e.peek!("z")).toEqual([0, 0, 1]);
  });

  it("a vector embedded while a reload runs stays in memory and is on disk once", async () => {
    const e = createEmbedder(roots);
    await e.embed("a", "a");
    // another writer changes the file, so the next queued step reloads it
    writeFileSync(cacheFile(), JSON.stringify({ hash: "z", vec: [0, 0, 1] }) + "\n");
    await Promise.all([e.embed("b", "b"), e.embed("c", "c")]);
    fetchMock.mockClear();
    await e.embed("b", "b");
    await e.embed("z", "z");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      lines()
        .map((l) => l.hash)
        .sort(),
    ).toEqual(["b", "c", "z"]);
  });

  it("skips a truncated line, keeps embedding, and the next compact rewrites the file clean", async () => {
    mkdirSync(vectorsDir(roots), { recursive: true });
    writeFileSync(cacheFile(), JSON.stringify({ hash: "z", vec: [0, 0, 1] }) + "\n" + '{"hash":"half","ve');
    const e = createEmbedder(roots);
    await e.ready!();
    expect(e.peek!("z")).toEqual([0, 0, 1]);
    await e.embed("n", "n");
    expect(await e.compact(new Set(["z", "n"]))).toBe(0);
    expect(lines().map((l) => l.hash)).toEqual(["z", "n"]);
  });

  it("a failed append is forgotten, so a later embed retries and writes it once", async () => {
    const e = createEmbedder(roots);
    await e.embed("a", "a");
    chmodSync(cacheFile(), 0o400);
    await expect(e.embed("b", "b")).rejects.toThrow();
    chmodSync(cacheFile(), 0o600);
    expect(e.peek!("b")).toBeUndefined();
    await e.embed("b", "b");
    expect(lines().map((l) => l.hash)).toEqual(["a", "b"]);
  });

  it("a model switch leaves the old embedder's later vectors out of the new cache", async () => {
    const cfg = { baseUrl: "http://127.0.0.1:9", model: "m1" };
    const old = createEmbedder(roots, cfg);
    await old.embed("a", "a");
    const fresh = createEmbedder(roots, { ...cfg, model: "m2" });
    await old.embed("late", "late");
    await fresh.embed("n", "n");
    expect(lines().map((l) => l.hash)).toEqual(["n"]);
  });

  it("currentEntryHashes hashes the text an entry's vector is cached under", () => {
    const dir = join(roots.kbBase, "domains", "wp", "entries");
    mkdirSync(dir, { recursive: true });
    const raw = "---\nid: kb-wp-AAAAAAA\ntitle: T\nsummary: S line\ndomain: wp\n---\n\nbody text\n";
    writeFileSync(join(dir, "kb-wp-AAAAAAA.md"), raw);
    const model = "nomic-embed-text";
    const expected = contentHash(embedInput({ title: "T", summary: "S line", role: "document", model }));
    expect([...currentEntryHashes(roots, model)]).toEqual([expected]);
  });

  it("embeds title + summary only, with nomic task prefixes only for a nomic model", () => {
    const parts = { title: "T", summary: "S", detail: "ignored body" } as { title: string; summary: string };
    expect(embedInput({ ...parts, role: "document", model: "nomic-embed-text" })).toBe("search_document: T\nS");
    expect(embedInput({ ...parts, role: "query", model: "nomic-embed-text:v1.5" })).toBe("search_query: T\nS");
    expect(embedInput({ ...parts, role: "query", model: "mxbai-embed-large" })).toBe("T\nS");
  });

  it("a cache built with another input version (or none) is discarded", async () => {
    const e1 = createEmbedder(roots);
    await e1.embed("a", "a");
    const metaPath = join(vectorsDir(roots), "meta.json");
    expect(JSON.parse(readFileSync(metaPath, "utf-8")).inputVersion).toBe(EMBED_INPUT_VERSION);

    // Same version: kept, no refetch.
    fetchMock.mockClear();
    await createEmbedder(roots).embed("a", "a");
    expect(fetchMock).not.toHaveBeenCalled();

    // An older cache (no inputVersion in meta) is thrown away: re-embed.
    const meta = JSON.parse(readFileSync(metaPath, "utf-8"));
    delete meta.inputVersion;
    writeFileSync(metaPath, JSON.stringify(meta));
    await createEmbedder(roots).embed("a", "a");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // A different version likewise.
    writeFileSync(metaPath, JSON.stringify({ ...meta, inputVersion: EMBED_INPUT_VERSION - 1 }));
    fetchMock.mockClear();
    await createEmbedder(roots).embed("a", "a");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // A different model likewise.
    writeFileSync(metaPath, JSON.stringify({ ...meta, inputVersion: EMBED_INPUT_VERSION, model: "other" }));
    fetchMock.mockClear();
    await createEmbedder(roots).embed("a", "a");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("defaults to Ollama on localhost:11434 with the plain model name as the cache key", async () => {
    vi.stubEnv("WOLFPACK_EMBED_PROVIDER", undefined);
    vi.stubEnv("WOLFPACK_EMBED_URL", undefined);
    vi.stubEnv("WOLFPACK_EMBED_MODEL", undefined);
    vi.stubEnv("WOLFPACK_EMBED_MODEL_DIR", undefined);
    vi.stubEnv("WOLFPACK_EMBED_THREADS", undefined);
    expect(resolveEmbedConfig()).toEqual({ baseUrl: "http://localhost:11434", model: "nomic-embed-text", provider: "ollama", threads: 1 });
    await createEmbedder(roots, resolveEmbedConfig()).embed("a", "a");
    expect(JSON.parse(readFileSync(join(vectorsDir(roots), "meta.json"), "utf-8")).model).toBe("nomic-embed-text");
  });

  it("lets WOLFPACK_EMBED_THREADS override the one-thread default", () => {
    vi.stubEnv("WOLFPACK_EMBED_THREADS", "4");
    expect(resolveEmbedConfig().threads).toBe(4);
  });

  it("fails with an InfraError naming the missing model file when the onnx model dir is empty, and keeps failing without touching Ollama", async () => {
    const modelDir = join(base, "no-model");
    const e = createEmbedder(roots, { baseUrl: "http://127.0.0.1:9", model: "nomic-embed-text", provider: "onnx", modelDir });
    const err = await e.embed("a", "a").catch((x: unknown) => x);
    expect(err).toBeInstanceOf(InfraError);
    expect((err as Error).message).toContain(join(modelDir, "model.onnx"));
    await expect(e.embed("b", "b")).rejects.toBeInstanceOf(InfraError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("switching provider discards the other provider's vectors instead of mixing them", async () => {
    const cfg = { baseUrl: "http://127.0.0.1:9", model: "nomic-embed-text" };
    await createEmbedder(roots, { ...cfg, provider: "ollama" }).embed("a", "a");
    expect(lines().map((l) => l.hash)).toEqual(["a"]);

    // onnx (model dir missing, so it cannot embed) still wipes the Ollama vectors on creation.
    createEmbedder(roots, { ...cfg, provider: "onnx", modelDir: join(base, "none") });
    expect(() => lines()).toThrow(); // cache file removed

    // Back on Ollama: "a" is embedded again, not served from the old cache.
    fetchMock.mockClear();
    await createEmbedder(roots, { ...cfg, provider: "ollama" }).embed("a", "a");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("entrySummary", () => {
  it("skips a blockquote banner above the lede", () => {
    const md = "---\nid: x\ntitle: T\n---\n\n# Paywall\n\n> Dated snapshot; see the current entry.\n\nPremium gates league creation only.\n";
    expect(entrySummary(md)).toBe("Premium gates league creation only.");
  });
  it("prefers the frontmatter summary", () => {
    expect(entrySummary('---\nid: x\nsummary: "From frontmatter"\n---\n\n# T\n\nLede here.\n')).toBe("From frontmatter");
  });
  it("falls back to the lede paragraph after the H1", () => {
    const md = "---\nid: x\ntitle: T\n---\n\n# Work Item Deletion\n\nAdded cascade deletion to the dashboard.\nSecond line.\n\n## Details\n\nMore.\n";
    expect(entrySummary(md)).toBe("Added cascade deletion to the dashboard.\nSecond line.");
  });
  it("is empty when there is no H1 or lede", () => {
    expect(entrySummary("---\nid: x\n---\n\nJust text.\n")).toBe("");
  });
});
