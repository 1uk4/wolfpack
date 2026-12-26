// wolfpack-test: no-cache
/**
 * The store boundary (docs/architecture/decisions/0008-kb-store-boundary.md):
 * curate (src/librarian) reaches knowledge storage only through
 * @wolfpack/kb-store/store (graph and sync live in kb-read and kb-store now). A file that touches the filesystem or git on its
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

/** A re-export shim: only `export * from` or `export { names } from` lines pointing into kb-store (comments aside). */
const SHIM_LINE = /^export (?:\*|\{[^}]*\}|type \{[^}]*\}) from "@wolfpack\/kb-store\/[\w/-]+";$/;
const isShim = (text: string): boolean => {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("//"));
  return lines.length > 0 && lines.every((l) => SHIM_LINE.test(l));
};

const all = ["librarian"].flatMap((d) => tsFiles(join(SRC, d))).map((p) => ({ abs: p, rel: relative(SRC, p), text: readFileSync(p, "utf-8") }));
/** Re-export shims kept for importers outside curate and read; nothing inside may import them. */
const shims = new Set(all.filter((f) => isShim(f.text)).map((f) => f.abs.replace(/\.ts$/, "")));
/** Non-test sources of curate and read, shims excluded. */
const files = all.filter((f) => !isShim(f.text));

const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Every module specifier a file pulls in: `from`, bare `import`, dynamic `import()`, `require()`. */
function specifiers(text: string): string[] {
  const c = code(text);
  const out: string[] = [];
  for (const re of [
    /\bfrom\s*(["'`])([^"'`]+)\1/g,
    /\bimport\s*(["'`])([^"'`]+)\1/g,
    /\bimport\s*\(\s*(["'`])([^"'`]+)\1/g,
    /\brequire\s*\(\s*(["'`])([^"'`]+)\1/g,
  ]) {
    for (const m of c.matchAll(re)) out.push(m[2]!);
  }
  return out;
}

/** A dynamic `import(x)` / `require(x)` whose argument is not a literal cannot be checked: it is refused too. */
const NON_LITERAL = /\b(?:import|require)\s*\(\s*(?!["'`])/;

const FS = /^(node:)?(fs|fs\/promises)$/;
const GIT = /^(node:)?child_process$/;
/** Every write helper the engine exports (atomicWrite, writeModelTable, the usage and ingest appenders, the writer lock) is a filesystem write like any other. */
const ENGINE_WRITE = new RegExp(
  String.raw`\b(?:atomicWrite|writeModelTable|appendUsageEvent|appendIngestLog|acquireWorkWriterLock)\s*\(|import\s*\{[^}]*\bappendLedger\b[^}]*\}\s*from\s*["']@wolfpack/engine`,
);
// (appendLedger is also the name of store's own ledger append, so only the engine import of it counts.)
/** Ways to reach fs without a visible specifier. */
const EVASION = /\b(?:createRequire|mainModule)\b|\bprocess\s*\.\s*binding\b/;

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
  it("curate imports store only through @wolfpack/kb-store/store, never a deep path or a shim", () => {
    const bad = files.flatMap((f) =>
      specifiers(f.text).flatMap((s) => {
        if (!s.startsWith(".")) return /^@wolfpack\/kb-store\/store\//.test(s) ? [`${f.rel}: ${s}`] : [];
        const target = resolve(dirname(f.abs), s).replace(/\.js$/, "");
        return /(^|\/)store\//.test(s) || shims.has(target) ? [`${f.rel}: ${s}`] : [];
      }),
    );
    expect(bad).toEqual([]);
  });

  it("no import or require is computed at run time, unless the file says why", () => {
    expect(files.filter((f) => NON_LITERAL.test(code(f.text)) && !marker(f.text, "allow")).map((f) => f.rel)).toEqual([]);
  });

  it("nothing reaches fs through createRequire, process.binding or mainModule", () => {
    expect(files.filter((f) => EVASION.test(code(f.text))).map((f) => f.rel)).toEqual([]);
  });

  it("only files that say why touch the filesystem or run git", () => {
    const bad = files
      .filter(touchesDisk)
      .filter((f) => !marker(f.text, "allow") && !marker(f.text, "debt"))
      .map((f) => f.rel);
    expect(bad).toEqual([]);
  });

  it("a marker is kept only by a file that still touches the disk", () => {
    const stale = files.filter((f) => (marker(f.text, "allow") || marker(f.text, "debt")) && !touchesDisk(f)).map((f) => f.rel);
    expect(stale).toEqual([]);
  });

  it("storage access still outside store is exactly the known debt (it may only shrink)", () => {
    expect(
      files
        .filter((f) => marker(f.text, "debt"))
        .map((f) => f.rel)
        .sort(),
    ).toEqual(["librarian/produce/domains.ts"]);
  });

  it("files allowed to touch the disk are exactly the known list (adding one needs an edit here)", () => {
    expect(
      files
        .filter((f) => marker(f.text, "allow"))
        .map((f) => f.rel)
        .sort(),
    ).toEqual([
      "librarian/intake.ts",
      "librarian/produce/commit.ts",
      "librarian/state/curator-state.ts",
      "librarian/state/embed-onnx.ts",
      "librarian/state/flat-fixture.ts",
      "librarian/state/park.ts",
    ]);
  });
});
