// wolfpack-test: no-cache
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const src = import.meta.dirname;
const TEST_FILE = /\.(test|spec)\.ts$/;
/** Bare node builtins that must not be imported without the node: prefix either. */
const BUILTINS = "fs|fs/promises|net|http|https|http2|crypto|child_process|os|path|url|dns|tls|dgram|cluster|worker_threads|stream|zlib|readline|perf_hooks";
const NODE_IMPORT = new RegExp(`(?:from|import\\(?|require\\()\\s*["'](?:node:[^"']+|(?:${BUILTINS})(?:/[^"']*)?)["']`);

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      // src/testing is test infrastructure (the stub hub server needs node:http); it is never imported by production code.
      if (p === join(src, "testing")) continue;
      walk(p, out);
    } else if (/\.(ts|tsx|mts)$/.test(name) && !TEST_FILE.test(name)) out.push(p);
  }
}

describe("@wolfpack/protocol", () => {
  it("is the wire contract only: no node builtin imports outside src/testing", () => {
    const files: string[] = [];
    walk(src, files);
    const offenders = files.filter((f) => NODE_IMPORT.test(readFileSync(f, "utf8"))).map((f) => relative(src, f));
    expect(offenders).toEqual([]);
  });
});
