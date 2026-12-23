// wolfpack-test: no-cache
/**
 * The KB boundary of memory (decisions 0080 and 0084): memory files contributions through `KbPort` and never reaches KB delivery code itself,
 * and no code other than the delivery transports sends to `/v1/contributions`.
 *
 * Two checks over the source tree:
 *  1. memory (outside tests and `testing/`) imports no delivery symbol from `@wolfpack/kb`, and builds a port (`createKbPort`) only in its two
 *     standalone CLI entry files, which are hosts of their own. Helper imports come from the leaf package @wolfpack/kb-core (F9b-6); only those
 *     two files may name @wolfpack/kb at all.
 *  2. every non-test source that names the exact route `/v1/contributions` is the route table, the SDK, the hub itself, or one of the two transports:
 *     the workerd outbox (and its legacy migration) and the wolfd feeder `hub-kb.ts`, which serves a wolf with no workerd. A new caller fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const MEMORY_SRC = dirname(fileURLToPath(import.meta.url));
const REPO = join(MEMORY_SRC, "..", "..", "..");

const SKIP = new Set(["node_modules", "dist", ".next", ".git", "__fixtures__", "docs"]);
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    if (SKIP.has(n)) return [];
    const p = join(dir, n);
    let isDir = false;
    try {
      isDir = statSync(p).isDirectory();
    } catch {
      return []; // a broken symlink is not a source
    }
    if (isDir) return sources(p);
    return /\.(ts|tsx|mjs)$/.test(n) && !/\.(test|spec|live\.test)\.[a-z]+$/.test(n) && !n.endsWith(".d.ts") ? [p] : [];
  });
}
const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** The names a file imports from `@wolfpack/kb-*` (static or dynamic destructured). */
function kbImports(text: string): string[] {
  const out: string[] = [];
  for (const m of code(text).matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']@wolfpack\/kb[^"']*["']/g))
    out.push(
      ...m[1]!
        .split(",")
        .map(
          (s) =>
            s
              .trim()
              .replace(/^type\s+/, "")
              .split(/\s+as\s+/)[0]!,
        )
        .filter(Boolean),
    );
  return out;
}

describe("memory and the KB (the port boundary)", () => {
  const files = sources(MEMORY_SRC).filter((f) => !f.includes(`${join(MEMORY_SRC, "testing")}`));
  const rel = (f: string) => relative(MEMORY_SRC, f);

  it("memory imports no delivery code from the KB package: filing is KbPort.submit, receipts and the hash check are port reads", () => {
    const DELIVERY = ["emit-delta", "tryEmitDelta", "renderContribution", "contributionFileName", "readReceipts", "checkContributions", "postContribution"];
    const bad = files.flatMap((f) =>
      kbImports(readFileSync(f, "utf-8"))
        .filter((n) => DELIVERY.includes(n))
        .map((n) => `${rel(f)}: ${n}`),
    );
    expect(bad).toEqual([]);
  });

  it("a dynamic import of the KB package is held to the same rule: no delivery symbol in a file that loads it dynamically", () => {
    const DELIVERY = ["emit-delta", "tryEmitDelta", "renderContribution", "contributionFileName", "readReceipts", "checkContributions", "postContribution"];
    const bad = files.flatMap((f) => {
      const t = code(readFileSync(f, "utf-8"));
      if (!/import\(\s*["']@wolfpack\/kb(?![-\w])/.test(t)) return [];
      return DELIVERY.filter((n) => new RegExp(`\\b${n}\\b`).test(t)).map((n) => `${rel(f)}: ${n}`);
    });
    expect(bad).toEqual([]);
  });

  it("memory source names @wolfpack/kb-read (the port builder) only in the two standalone CLI entry files and the wolf runtime port (consolidation/kb-port.ts) (everything else comes from @wolfpack/kb-core)", () => {
    const named = files
      .filter((f) => /@wolfpack\/kb-read/.test(code(readFileSync(f, "utf-8"))))
      .map(rel)
      .sort();
    expect(named).toEqual(["cli.ts", "consolidation/kb-port.ts"]);
  });

  it("a KbPort is built only by the standalone CLI entry files; library code takes the port it is given", () => {
    const builders = files
      .filter((f) => /\bcreateKbPort\s*\(/.test(code(readFileSync(f, "utf-8"))))
      .map(rel)
      .sort();
    expect(builders).toEqual(["cli.ts", "consolidation/kb-port.ts"]);
  });
});

describe("no second direct caller of /v1/contributions", () => {
  it("only the route table, the SDK, the hub and the two delivery transports name the route", () => {
    const roots = ["packages", "apps"].map((d) => join(REPO, d));
    // only checked-in sources: build output (e.g. the desktop runtime bundles CI builds before the tests) bundles the transports and is not a caller
    let tracked: Set<string> | null = null;
    try {
      tracked = new Set(execFileSync("git", ["ls-files", "packages", "apps"], { cwd: REPO, encoding: "utf-8" }).split("\n").filter(Boolean));
    } catch {
      tracked = null; // no git: fall back to the walk
    }
    const named = roots
      .flatMap((r) => {
        try {
          return sources(r);
        } catch {
          return [];
        }
      })
      .filter((f) => {
        const r = relative(REPO, f).split("\\").join("/");
        return tracked === null ? !r.startsWith("apps/desktop/runtime/") : tracked.has(r); // no git: skip the desktop runtime bundle
      })
      .filter((f) => /\/v1\/contributions(?![/\w-])/.test(code(readFileSync(f, "utf-8"))))
      .map((f) => relative(REPO, f))
      .sort();
    const ALLOWED = [
      // route table, SDK, the hub's own handler (definitions, not callers)
      "packages/client/src/routes/ops.ts",
      "packages/client/src/v1/transition.ts",
      "packages/protocol/src/routes.ts",
      "packages/protocol/src/v1/outbox.ts",
      "packages/protocol/src/v1/routes.ts",
      // the shared hub contract suite looks the response schema up by route (it states the contract, it is not a delivery path)
      "packages/protocol/src/testing/contract/hub-suite.ts",
      // the two delivery transports (decision 0084): the machine outbox, and the feeder for a wolf with no workerd
      "packages/kb-curate/src/hub-kb.ts",
      "packages/workerd/src/services/outbox.ts",
    ];
    const extra = named.filter((f) => !ALLOWED.includes(f) && !f.startsWith("packages/hubd/src/"));
    expect(extra).toEqual([]);
  });
});
