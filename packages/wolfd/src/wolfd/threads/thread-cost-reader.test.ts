/**
 * ThreadCosts incremental reader (work-wolfpack-gPSDbx4). Seam: the exported class over a real temp ledger dir.
 * Catches a ledger replaced by a file of the same size, and a ledger truncated then rewritten past the old offset;
 * misses the HTTP route (thread-cost.test.ts).
 */
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ThreadCosts } from "./thread-cost.js";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const line = (id: string, thread: string, input: number) =>
  JSON.stringify({
    id,
    ts: "2026-12-01T00:00:00.000Z",
    wolf: "w",
    source: "engine",
    use: "main",
    provider: "anthropic",
    billing: "api",
    model: "m",
    input,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    costSource: "unknown",
    thread,
  }) + "\n";

describe("ThreadCosts file replacement", () => {
  it("re-reads a ledger replaced by a file of the same size", async () => {
    dir = mkdtempSync(join(tmpdir(), "cost-reader-"));
    const file = join(dir, "2026-12.jsonl");
    writeFileSync(file, line("a", "w/home", 10));
    const c = new ThreadCosts(dir);
    expect((await c.get("w/home")).input).toBe(10);
    writeFileSync(file, line("b", "w/home", 20)); // same byte length, different content
    await c.refresh();
    expect((await c.get("w/home")).input).toBe(20);
  });

  it("does not double count a ledger truncated and rewritten past the old offset", async () => {
    dir = mkdtempSync(join(tmpdir(), "cost-reader-"));
    const file = join(dir, "2026-12.jsonl");
    writeFileSync(file, line("a", "w/home", 10));
    const c = new ThreadCosts(dir);
    expect((await c.get("w/home")).input).toBe(10);
    writeFileSync(file, line("b", "w/home", 7) + line("c", "w/home", 5) + line("d", "w/home", 1)); // longer than before
    await c.refresh();
    const got = await c.get("w/home");
    expect(got.input).toBe(13);
    expect(got.calls).toBe(3);
  });

  it("re-reads a ledger replaced by renaming a new file over it", async () => {
    dir = mkdtempSync(join(tmpdir(), "cost-reader-"));
    const file = join(dir, "2026-12.jsonl");
    writeFileSync(file, line("a", "w/home", 10));
    const c = new ThreadCosts(dir);
    expect((await c.get("w/home")).input).toBe(10);
    writeFileSync(join(dir, "tmp.new"), line("b", "w/home", 20)); // not a ledger name; new inode
    renameSync(join(dir, "tmp.new"), file);
    await c.refresh();
    const got = await c.get("w/home");
    expect(got.input).toBe(20);
    expect(got.calls).toBe(1);
  });

  it("accumulates an append-only file shorter than the head fingerprint", async () => {
    dir = mkdtempSync(join(tmpdir(), "cost-reader-"));
    const file = join(dir, "2026-12.jsonl");
    writeFileSync(file, line("a", "w/home", 1));
    const c = new ThreadCosts(dir);
    expect((await c.get("w/home")).input).toBe(1);
    appendFileSync(file, line("b", "w/home", 2));
    await c.refresh();
    appendFileSync(file, line("c", "w/home", 4));
    await c.refresh();
    const got = await c.get("w/home");
    expect(got.input).toBe(7);
    expect(got.calls).toBe(3);
  });

  it("reseeds when the ledger becomes shorter than the read offset", async () => {
    dir = mkdtempSync(join(tmpdir(), "cost-reader-"));
    const file = join(dir, "2026-12.jsonl");
    writeFileSync(file, line("a", "w/home", 10) + line("b", "w/home", 20));
    const c = new ThreadCosts(dir);
    expect((await c.get("w/home")).input).toBe(30);
    writeFileSync(file, line("c", "w/home", 3));
    await c.refresh();
    const got = await c.get("w/home");
    expect(got.input).toBe(3);
    expect(got.calls).toBe(1);
  });
});
