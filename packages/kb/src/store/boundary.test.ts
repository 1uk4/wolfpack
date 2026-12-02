/**
 * The store boundary (docs/architecture/decisions/0004-kb-store-boundary.md):
 * curate (src/librarian) and read (src/graph, src/sync) reach knowledge storage
 * only through store/index.js, and write files only where a file says why.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return tsFiles(p);
    return n.endsWith(".ts") && !n.endsWith(".test.ts") ? [p] : [];
  });
}

/** Non-test sources of curate and read. Re-export shims (`export * from "../store/x.js"` and nothing else) are skipped. */
const files = ["librarian", "graph", "sync"]
  .flatMap((d) => tsFiles(join(SRC, d)))
  .map((p) => ({ rel: relative(SRC, p), text: readFileSync(p, "utf-8") }))
  .filter((f) => !/^(export \* from "\.\.\/store\/[\w-]+\.js";\s*)+$/.test(f.text));

const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const WRITE_SYMBOLS = /\b(writeFileSync|appendFileSync|renameSync|rmSync|unlinkSync|copyFileSync|mkdirSync|cpSync|writeFile|appendFile|rename|rm|unlink|copyFile|mkdir|cp|writeSync|atomicWrite)\s*\(/;
const GIT = /from "node:child_process"/;

describe("store boundary", () => {
  it("curate and read import store only through store/index.js", () => {
    const bad = files.flatMap((f) =>
      [...code(f.text).matchAll(/from "([^"]*\/store\/[^"]*)"/g)].filter((m) => !m[1].endsWith("/store/index.js")).map((m) => `${f.rel}: ${m[1]}`)
    );
    expect(bad).toEqual([]);
  });

  it("only files that say why write files or run git", () => {
    const bad = files
      .filter((f) => WRITE_SYMBOLS.test(code(f.text)) || GIT.test(code(f.text)))
      .filter((f) => !/\/\/ boundary-(allow|debt): \S/.test(f.text))
      .map((f) => f.rel);
    expect(bad).toEqual([]);
  });

  it("storage writes still outside store are exactly the known debt (it may only shrink)", () => {
    const debt = files.filter((f) => /\/\/ boundary-debt: \S/.test(f.text)).map((f) => f.rel).sort();
    expect(debt).toEqual([
      "librarian/domains.ts",
      "librarian/groups.ts",
      "librarian/rebuild-commit.ts",
      "librarian/rebuild-plan-file.ts",
      "librarian/rebuild-recover.ts",
      "librarian/reorg.ts",
      "librarian/sweep-strip.ts",
    ]);
  });
});
