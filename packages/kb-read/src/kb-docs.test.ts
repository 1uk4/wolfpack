import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createEmbeddingCache, matchKb, type EmbeddingCache } from "./kb-match.js";

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

function kb() {
  const kbBase = mkdtempSync(join(tmpdir(), "kb-docs-"));
  made.push(kbBase);
  const dir = (domain: string, folder = "entries") => join(kbBase, "domains", domain, folder);
  const write = (domain: string, id: string, body: string, folder = "entries") => {
    mkdirSync(dir(domain, folder), { recursive: true });
    writeFileSync(join(dir(domain, folder), `${id}.md`), `---\ntitle: ${id}\n---\n${body}\n`);
  };
  return { roots: { kbBase }, dir, write };
}

const found = async (k: ReturnType<typeof kb>, cache: EmbeddingCache, body: string, readable?: Set<string>, retired = false) =>
  (await matchKb(k.roots, [{ title: "", body }], {}, readable, cache, 100, retired)).results[0]!.matches.map((m) => m.id).sort();

describe("kept KB entries", () => {
  it("follow edits (even with size and mtime unchanged), additions, removals and retiring", async () => {
    const k = kb();
    const cache = createEmbeddingCache();
    k.write("wolfpack", "a", "red green blue");
    k.write("wolfpack", "b", "red green blue");
    expect(await found(k, cache, "red green blue")).toEqual(["a", "b"]);

    const file = join(k.dir("wolfpack"), "a.md");
    const before = statSync(file);
    k.write("wolfpack", "a", "one two three!");
    utimesSync(file, before.atime, before.mtime);
    expect(await found(k, cache, "red green blue")).toEqual(["b"]);
    expect(await found(k, cache, "one two three")).toEqual(["a"]);

    k.write("wolfpack", "c", "red green blue");
    mkdirSync(k.dir("wolfpack", "retired"), { recursive: true });
    renameSync(join(k.dir("wolfpack"), "b.md"), join(k.dir("wolfpack", "retired"), "b.md"));
    expect(await found(k, cache, "red green blue")).toEqual(["c"]);
    expect(await found(k, cache, "red green blue", undefined, true)).toEqual(["b", "c"]);
    rmSync(join(k.dir("wolfpack"), "c.md"));
    expect(await found(k, cache, "red green blue")).toEqual([]);
  });

  it("never answer from a domain outside the caller's reach", async () => {
    const k = kb();
    const cache = createEmbeddingCache();
    k.write("open", "a", "red green blue");
    k.write("private", "p", "red green blue");
    expect(await found(k, cache, "red green blue")).toEqual(["a", "p"]);
    expect(await found(k, cache, "red green blue", new Set(["open"]))).toEqual(["a"]);
  });

  it("are all answered, by concurrent requests and past the memory bound, when many need preparing", async () => {
    const k = kb();
    const ids = Array.from({ length: 60 }, (_, i) => `e${String(i).padStart(2, "0")}`);
    for (const id of ids) k.write("wolfpack", id, "red green blue");
    const cache = createEmbeddingCache(10, 20_000);
    const both = await Promise.all([found(k, cache, "red green blue"), found(k, cache, "red green blue")]);
    expect(both).toEqual([ids, ids]);
    expect(await found(k, cache, "red green blue")).toEqual(ids);
  });

  it("are not read for a forbidden domain a restricted caller names", async () => {
    const k = kb();
    const cache = createEmbeddingCache();
    k.write("open", "a", "red green blue");
    k.write("private", "p", "red green blue");
    const ask = () => matchKb(k.roots, [{ title: "", body: "red green blue", domain: "private" }], {}, new Set(["open"]), cache);
    expect((await ask()).results[0]!.matches).toEqual([]);
    expect(await found(k, cache, "red green blue")).toEqual(["a", "p"]);
    expect((await ask()).results[0]!.matches).toEqual([]);
  });

  it("are still answered after a request failed while preparing them", async () => {
    const k = kb();
    const ids = Array.from({ length: 20 }, (_, i) => `e${String(i).padStart(2, "0")}`);
    for (const id of ids) k.write("wolfpack", id, "red green blue");
    const cache = createEmbeddingCache();
    const clock = vi.spyOn(performance, "now").mockImplementationOnce(() => {
      throw new Error("clock failed");
    });
    await expect(found(k, cache, "red green blue")).rejects.toThrow("clock failed");
    clock.mockRestore();
    expect(await found(k, cache, "red green blue")).toEqual(ids);
  });

  it("give the text results when the embedding service is down", async () => {
    const k = kb();
    k.write("wolfpack", "a", "red green blue");
    k.write("wolfpack", "b", "red green blue yellow");
    const candidates = [{ title: "a", body: "red green blue" }];
    const down = { url: "http://embedder", fetch: () => Promise.reject(new Error("refused")) };
    vi.spyOn(console, "warn").mockImplementationOnce(() => {});
    const r = await matchKb(k.roots, candidates, down, undefined, createEmbeddingCache());
    expect(r.fallback).toBe("embeddings unavailable: candidate batch 1/1 unreachable");
    expect(r.results).toEqual((await matchKb(k.roots, candidates)).results);
    expect(r.results[0]!.matches.map((m) => m.id)).toEqual(["a", "b"]);
  });
});
