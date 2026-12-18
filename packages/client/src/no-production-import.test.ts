import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// HttpConsoleClient is the test-rig client (http.ts); production code talks to the hub through the V1 SDK (createV1Client).
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
/** The rigs that may still build on it until they move to the V1 SDK. */
const RIGS = new Set(["packages/harness/src/wolfd/testing/test-wolf.ts", "packages/harness/src/wolfd/testing/test-ask-call.ts", "packages/workerd/src/testing/link-rig.ts"]);
const SKIP_DIRS = new Set(["node_modules", "dist", ".next", "out", "build", ".turbo"]);

function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) sources(join(dir, e.name), out); }
    else if (/\.(ts|tsx|mts|mjs|js)$/.test(e.name) && !/\.test\.|\.d\.ts$/.test(e.name)) out.push(join(dir, e.name));
  }
  return out;
}

describe("HttpConsoleClient stays out of production code", () => {
  it("no production source outside @wolfpack/client and the allow-listed test rigs names HttpConsoleClient", () => {
    const roots = ["packages", "apps"].flatMap((top) => readdirSync(join(ROOT, top), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(ROOT, top, d.name)));
    const users = roots
      .filter((r) => relative(ROOT, r) !== join("packages", "client"))
      .flatMap((r) => sources(r))
      .map((f) => relative(ROOT, f).split("\\").join("/"))
      .filter((f) => !RIGS.has(f) && /\bHttpConsoleClient\b/.test(readFileSync(join(ROOT, f), "utf8")));
    expect(users).toEqual([]);
  });
});
