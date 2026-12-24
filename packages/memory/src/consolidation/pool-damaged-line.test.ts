import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readPool, settlePool } from "./pool.js";

let den: string;
const poolFile = () => join(den, ".memory", "pool", "observations.jsonl");
const obs = (c: string) => ({ timestamp: "2026-10-20T10:00:00Z", recordedAt: "2026-10-20T10:00:00Z", content: c });

beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "pool-damaged-"));
  mkdirSync(join(den, ".memory", "pool"), { recursive: true });
});
afterEach(() => rmSync(den, { recursive: true, force: true }));

describe("a damaged pool line does not hide the rest of the pool", () => {
  it("recovers a NUL-prefixed valid line and skips garbage with one warning naming the line", async () => {
    writeFileSync(poolFile(), [JSON.stringify(obs("a")), "\u0000".repeat(770) + JSON.stringify(obs("b")), "{garbage", JSON.stringify(obs("c"))].join("\n") + "\n");
    const warnings: string[] = [];
    const got = await readPool(den, (m) => warnings.push(m));
    expect(got.map((o) => o.content)).toEqual(["a", "b", "c"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("line 3");
  });

  it("settling moves unparseable lines to corrupt.jsonl and keeps the rest", async () => {
    writeFileSync(poolFile(), [JSON.stringify(obs("a")), "{garbage", JSON.stringify(obs("c"))].join("\n") + "\n");
    await settlePool(den, [{ obs: obs("a"), outcome: "den" as never, target: "t" }]);
    expect((await readPool(den)).map((o) => o.content)).toEqual(["c"]);
    const q = join(den, ".memory", "pool", "corrupt.jsonl");
    expect(existsSync(q)).toBe(true);
    expect(readFileSync(q, "utf-8")).toBe("{garbage\n");
  });
});
