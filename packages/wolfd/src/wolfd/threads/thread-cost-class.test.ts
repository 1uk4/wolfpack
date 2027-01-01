/**
 * ThreadCosts ledger reading (work-wolfpack-nN6Dwwj, feature work-wolfpack-TDf57vo): seed cap, torn rows, month rollover,
 * window edges and long lines. Seam: the exported class over real ledger files in a temp dir. Misses the HTTP route (thread-cost.test.ts).
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreadCosts } from "./thread-cost.js";

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});
const fresh = () => (dir = mkdtempSync(join(tmpdir(), "wolf-cost-")));
const line = (id: string, input = 1, pad = 0) =>
  JSON.stringify({
    id,
    ts: "2026-01-01T00:00:00.000Z",
    wolf: "w",
    source: "engine",
    use: "main",
    provider: "anthropic",
    billing: "api",
    model: pad ? "m".repeat(pad) : "m",
    input,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    costSource: "unknown",
    thread: "t/a",
  }) + "\n";

describe("ThreadCosts ledger reading", () => {
  it("prices a restated plug-in row with the pack's price override", async () => {
    fresh();
    const plugin = join(dir, "plugins", "acme");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "package.json"), JSON.stringify({ wolfpack: { apiVersion: 1, providers: ["acme-plan"], ownCredentials: true } }));
    vi.stubEnv("WOLFPACK_PLUGINS_DIR", join(dir, "plugins"));
    writeFileSync(join(dir, "2026-01.jsonl"), line("a", 1_000_000).replace('"anthropic","billing":"api"', '"acme-plan","billing":"acme-plan"'));
    const priceOverride = { version: "t", models: { m: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0 } } };
    try {
      expect((await new ThreadCosts(dir, { priceOverride }).get("t/a")).notionalUsd).toBe(10);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("drops an oversize row cut at EOF and counts the next row once", async () => {
    fresh();
    const f = join(dir, "2026-01.jsonl");
    writeFileSync(f, line("a"));
    const c = new ThreadCosts(dir, { chunkBytes: 256, maxLineBytes: 1000 });
    await c.get("t/a");
    // the rest of the oversize row happens to parse as a row: only discardOpen keeps it out
    appendFileSync(f, "x".repeat(2000));
    await c.refresh();
    appendFileSync(f, line("tail") + line("z"));
    await c.refresh();
    expect((await c.get("t/a")).calls).toBe(2);
  });

  it("a read that throws mid-scan does not double count after a later refresh", async () => {
    fresh();
    const f = join(dir, "2026-01.jsonl");
    const L = Buffer.byteLength(line("r0"));
    writeFileSync(f, Array.from({ length: 6 }, (_, i) => line(`r${i}`)).join(""));
    let reads = 0;
    let fail = true;
    const failing = (async (...a: Parameters<typeof open>) => {
      const fh = await open(...a);
      const read = fh.read.bind(fh) as (...x: unknown[]) => Promise<unknown>;
      (fh as unknown as { read: unknown }).read = (...x: unknown[]) => (fail && ++reads === 2 ? Promise.reject(new Error("EIO")) : read(...x));
      return fh;
    }) as typeof open;
    const c = new ThreadCosts(dir, { chunkBytes: L * 2, open: failing });
    await c.get("t/a").catch(() => {});
    fail = false;
    await c.refresh();
    expect((await c.get("t/a")).calls).toBe(6);
  });

  it("a cap below the ledger size leaves old rows out and a refresh does not add them", async () => {
    fresh();
    const rows = Array.from({ length: 40 }, (_, i) => line(`r${i}`)).join("");
    writeFileSync(join(dir, "2026-01.jsonl"), rows);
    writeFileSync(join(dir, "2026-02.jsonl"), rows);
    const c = new ThreadCosts(dir, { maxBytes: Buffer.byteLength(rows) });
    const first = await c.get("t/a");
    expect(first.partial).toBe(true);
    expect(first.calls).toBe(40);
    await c.refresh();
    expect((await c.get("t/a")).calls).toBe(first.calls);
  });

  it("a row torn at seed time is counted once when it completes", async () => {
    fresh();
    const f = join(dir, "2026-01.jsonl");
    const whole = line("b");
    writeFileSync(f, line("a") + whole.slice(0, 30));
    const c = new ThreadCosts(dir);
    expect((await c.get("t/a")).calls).toBe(1);
    appendFileSync(f, whole.slice(30));
    await c.refresh();
    await c.refresh();
    expect((await c.get("t/a")).calls).toBe(2);
  });

  it("rows in a new month file are counted after a rollover", async () => {
    fresh();
    writeFileSync(join(dir, "2026-01.jsonl"), line("a"));
    const c = new ThreadCosts(dir);
    await c.get("t/a");
    writeFileSync(join(dir, "2026-02.jsonl"), line("b") + line("c"));
    await c.refresh();
    expect((await c.get("t/a")).calls).toBe(3);
  });

  it("a seed window starting on a line boundary keeps that row", async () => {
    fresh();
    const b = line("b", 10);
    writeFileSync(join(dir, "2026-01.jsonl"), line("a", 1) + b);
    const got = await new ThreadCosts(dir, { maxBytes: Buffer.byteLength(b) }).get("t/a");
    expect([got.partial, got.calls, got.input]).toEqual([true, 1, 10]);
  });

  it("a line longer than the read chunk does not stall later rows", async () => {
    fresh();
    const f = join(dir, "2026-01.jsonl");
    writeFileSync(f, line("a"));
    const c = new ThreadCosts(dir, { chunkBytes: 256 });
    await c.get("t/a");
    appendFileSync(f, line("big", 1, 2000) + line("z"));
    await c.refresh();
    expect((await c.get("t/a")).calls).toBe(3);
  });

  it("drops a line over maxLineBytes and still counts the rows after it, in the seed and in a refresh", async () => {
    fresh();
    const f = join(dir, "2026-01.jsonl");
    writeFileSync(f, line("a") + line("big", 1, 3000) + line("b"));
    const c = new ThreadCosts(dir, { chunkBytes: 256, maxLineBytes: 1000 });
    expect((await c.get("t/a")).calls).toBe(2);
    appendFileSync(f, line("big2", 1, 3000) + line("z"));
    await c.refresh();
    expect((await c.get("t/a")).calls).toBe(3);
  });
});
