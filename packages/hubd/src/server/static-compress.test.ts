import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCompressor } from "./static-compress.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hubd-compress-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const versionOf = async (file: string) => file;
function source(name: string): string {
  const file = join(dir, name);
  writeFileSync(file, name.repeat(2000));
  return file;
}

describe("static compressor", () => {
  it("compresses once for requests that arrive together", async () => {
    const compressor = createCompressor(1_000_000);
    const a = source("a");
    const [one, two] = await Promise.all([compressor.get(a, a, versionOf, "br"), compressor.get(a, a, versionOf, "br")]);
    expect(two.body).toBe(one.body);
  });

  it("drops the least recently used result once over its byte limit", async () => {
    const [a, b, c] = [source("a"), source("b"), source("c")];
    const size = (await createCompressor(1_000_000).get(a, a, versionOf, "br")).body.length;
    const compressor = createCompressor(size * 2.5);
    const get = (f: string) => compressor.get(f, f, versionOf, "br");
    await get(a);
    await get(b);
    await get(a);
    await get(c);
    for (const f of [a, b, c]) rmSync(f);
    await expect(get(a)).resolves.toMatchObject({ stable: true });
    await expect(get(c)).resolves.toMatchObject({ stable: true });
    await expect(get(b)).rejects.toThrow("ENOENT");
  });
});
