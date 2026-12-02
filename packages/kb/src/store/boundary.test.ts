/**
 * The store boundary (docs/architecture/decisions/0004-kb-store-boundary.md):
 * curate (src/librarian) and read (src/graph, src/sync) reach knowledge storage
 * only through store/index.js. A file that touches the filesystem or git on its
 * own says why in a header marker, and the marked files are pinned below.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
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

const SHIM = /^(export \* from "\.\.\/store\/[\w-]+\.js";\s*)+$/;

const all = ["librarian", "graph", "sync"].flatMap((d) => tsFiles(join(SRC, d))).map((p) => ({ abs: p, rel: relative(SRC, p), text: readFileSync(p, "utf-8") }));
/** Re-export shims kept for importers outside curate and read; nothing inside may import them. */
const shims = new Set(all.filter((f) => SHIM.test(f.text)).map((f) => f.abs.replace(/\.ts$/, "")));
/** Non-test sources of curate and read, shims excluded. */
const files = all.filter((f) => !SHIM.test(f.text));

const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Every module specifier a file pulls in: `from`, bare `import`, dynamic `import()`, `require()`. */
function specifiers(text: string): string[] {
  const c = code(text);
  const out: string[] = [];
  for (const re of [/\bfrom\s*(["'`])([^"'`]+)\1/g, /\bimport\s*(["'`])([^"'`]+)\1/g, /\bimport\s*\(\s*(["'`])([^"'`]+)\1/g, /\brequire\s*\(\s*(["'`])([^"'`]+)\1/g]) {
    for (const m of c.matchAll(re)) out.push(m[2]!);
  }
  return out;
}

/** A dynamic `import(x)` / `require(x)` whose argument is not a literal cannot be checked: it is refused too. */
const NON_LITERAL = /\b(?:import|require)\s*\(\s*(?!["'`])/;

const FS = /^(node:)?(fs|fs\/promises)$/;
const GIT = /^(node:)?child_process$/;
/** Writing through the engine's atomic writer is a filesystem write like any other. */
const ENGINE_WRITE = /\batomicWrite\s*\(/;

/** Markers count only as `//` lines at the very top of the file. */
function header(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("//")) break;
    out.push(line);
  }
  return out;
}
const marker = (text: string, kind: "allow" | "debt") => header(text).some((l) => new RegExp(`^// boundary-${kind}: \\S`).test(l));

const touchesDisk = (f: { text: string }) => specifiers(f.text).some((s) => FS.test(s) || GIT.test(s)) || ENGINE_WRITE.test(code(f.text));

describe("store boundary", () => {
  it("curate and read import store only through store/index.js, never a shim", () => {
    const bad = files.flatMap((f) =>
      specifiers(f.text).flatMap((s) => {
        if (!s.startsWith(".")) return [];
        const target = resolve(dirname(f.abs), s).replace(/\.js$/, "");
        const storeDeep = /(^|\/)store\//.test(s) && !s.endsWith("/store/index.js");
        return storeDeep || shims.has(target) ? [`${f.rel}: ${s}`] : [];
      })
    );
    expect(bad).toEqual([]);
  });

  it("no import or require is computed at run time, unless the file says why", () => {
    expect(files.filter((f) => NON_LITERAL.test(code(f.text)) && !marker(f.text, "allow")).map((f) => f.rel)).toEqual([]);
  });

  it("only files that say why touch the filesystem or run git", () => {
    const bad = files.filter(touchesDisk).filter((f) => !marker(f.text, "allow") && !marker(f.text, "debt")).map((f) => f.rel);
    expect(bad).toEqual([]);
  });

  it("a marker is kept only by a file that still touches the disk", () => {
    const stale = files.filter((f) => (marker(f.text, "allow") || marker(f.text, "debt")) && !touchesDisk(f)).map((f) => f.rel);
    expect(stale).toEqual([]);
  });

  it("storage access still outside store is exactly the known debt (it may only shrink)", () => {
    expect(files.filter((f) => marker(f.text, "debt")).map((f) => f.rel).sort()).toEqual(["librarian/domains.ts"]);
  });

  it("files allowed to touch the disk are exactly the known list (adding one needs an edit here)", () => {
    expect(files.filter((f) => marker(f.text, "allow")).map((f) => f.rel).sort()).toEqual([
      "graph/fixture.ts",
      "librarian/activity.ts",
      "librarian/backoff.ts",
      "librarian/commit.ts",
      "librarian/curator-state.ts",
      "librarian/drain.ts",
      "librarian/embed-onnx.ts",
      "librarian/embed.ts",
      "librarian/flat-fixture.ts",
      "librarian/intake.ts",
      "librarian/llm-split.ts",
      "librarian/park.ts",
      "librarian/progress.ts",
      "librarian/work-links.ts",
      "sync/kb-sync.ts",
    ]);
  });
});
