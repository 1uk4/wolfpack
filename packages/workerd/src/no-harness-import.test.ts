// wolfpack-test: no-cache
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === "testing" ? [] : walk(p)) : [p];
  });
}

it("no non-test workerd source imports @wolfpack/harness or @wolfpack/hubd", () => {
  const src = dirname(fileURLToPath(import.meta.url));
  const bad = walk(src)
    .filter((f) => /\.(ts|mjs)$/.test(f) && !/\.test\.ts$/.test(f))
    .filter((f) => /(from|import\()\s*["']@wolfpack\/(harness|hubd)/.test(readFileSync(f, "utf8")));
  expect(bad).toEqual([]);
});
