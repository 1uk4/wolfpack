// wolfpack-test: no-cache
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "../../../..");
const SKIP_DIRS = new Set(["node_modules", "dist", ".next", "out", "build", "coverage"]);
const SOURCE = /\.(ts|tsx|mts|js|mjs)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx|mts)$|\.test-helpers?\.ts$/;

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (SOURCE.test(name)) out.push(p);
  }
}

function sourceRoots(): string[] {
  const roots: string[] = [];
  for (const group of ["packages", "apps"]) {
    const g = join(root, group);
    for (const name of readdirSync(g)) {
      const p = join(g, name);
      if (!statSync(p).isDirectory()) continue;
      roots.push(name.endsWith("-extension") ? p : join(p, "src"));
    }
  }
  return roots;
}

describe("@wolfpack/client/mock", () => {
  it("is never imported by production code", () => {
    const files: string[] = [];
    for (const r of sourceRoots()) {
      try {
        walk(r, files);
      } catch {
        /* package without src */
      }
    }
    const offenders = files
      .map((f) => relative(root, f))
      .filter((f) => !f.startsWith("packages/client/src/mock/"))
      .filter((f) => !TEST_FILE.test(f) && !/\.integration\.test\./.test(f) && !/(^|\/)(tests?|__tests__|testing)\//.test(f))
      .filter((f) => /(?:from|import\(?)\s*["'][^"'\n]*(?:@wolfpack\/client\/mock|client\/src\/mock)[^"'\n]*["']/.test(readFileSync(join(root, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
