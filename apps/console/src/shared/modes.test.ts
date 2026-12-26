import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { detectMode } from "./modes.ts";

const ok = async () => new Response("{}", { status: 200 });

describe("detectMode", () => {
  it("stays in hub mode outside the desktop bundle and makes no probe", async () => {
    let calls = 0;
    const r = await detectMode({
      desktopBundle: false,
      directOrigin: "http://127.0.0.1:7141",
      fetch: async () => {
        calls++;
        return ok();
      },
    });
    assert.deepEqual([r, calls], [{ mode: "hub", baseUrl: "" }, 0]);
  });

  it("picks the direct path in the desktop bundle when the configured probe answers", async () => {
    const seen: string[] = [];
    const r = await detectMode({
      desktopBundle: true,
      directOrigin: "http://127.0.0.1:7141/",
      probePath: "/healthz",
      fetch: async (u) => {
        seen.push(String(u));
        return ok();
      },
    });
    assert.deepEqual([r, seen], [{ mode: "direct", baseUrl: "http://127.0.0.1:7141/direct" }, ["http://127.0.0.1:7141/healthz"]]);
  });

  it("falls back to hub mode when the probe fails, answers an error, or no origin is set", async () => {
    const down = await detectMode({
      desktopBundle: true,
      directOrigin: "http://127.0.0.1:1",
      fetch: async () => {
        throw new Error("refused");
      },
    });
    const bad = await detectMode({ desktopBundle: true, directOrigin: "http://127.0.0.1:1", fetch: async () => new Response("", { status: 503 }) });
    const none = await detectMode({ desktopBundle: true, fetch: ok });
    assert.deepEqual([down.mode, bad.mode, none.mode], ["hub", "hub", "hub"]);
  });
});

// The new shell may not reach the retired modes (F16-8): walk the static shell's relative import graph from its entry page.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FORBIDDEN = [
  /relay-mode/,
  /single-mac/,
  /hub-auth/,
  /response-cache/,
  /console-client/,
  /(^|\/)mock(\.|\/|$)/,
  /(^|\/)app\/api\/|^\/api\/|src\/server\//,
];
const SPEC = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;

// A type-only import is erased at build time: it reaches no module at runtime. Matches only `import type … from "x"` and
// `export type {…} from "x"` statements, from the start of a line; braces may span lines, nothing else may.
const TYPE_ONLY = /^(?:import|export) type[ \t]+(?:\{[^}]*\}|[^\n{}"';]+)[ \t]*from[ \t]*["'][^"']+["'];?/gm;

function runtimeSpecs(src: string): string[] {
  return [...src.replace(TYPE_ONLY, "").matchAll(SPEC)].map((m) => m[1]!);
}

function isForbidden(spec: string): boolean {
  return FORBIDDEN.some((f) => f.test(spec)) || /^@wolfpack\/client$|@wolfpack\/client\/(?!browser)/.test(spec);
}

describe("the import-graph matcher", () => {
  it("flags server paths and a runtime client import, but not the browser entry", () => {
    for (const spec of ["app/api/x", "/api/x", "src/server/x", "@wolfpack/client", "@wolfpack/client/node"]) {
      assert.equal(isForbidden(runtimeSpecs(`import { a } from "${spec}";`)[0]!), true, spec);
    }
    assert.equal(isForbidden("@wolfpack/client/browser"), false);
  });

  it("ignores type-only imports, including multi-line braces", () => {
    const src = 'import type { A } from "/api/x";\nexport type {\n B,\n C\n} from "src/server/y"\nimport type D from "@wolfpack/client"\n';
    assert.deepEqual(runtimeSpecs(src), []);
  });

  it("does not strip a runtime import that follows a type alias with no semicolon", () => {
    const src = 'export type Foo = {\n a: string\n}\nimport { x } from "@wolfpack/client"\nexport type Bar = string\nimport y from "/api/y"\n';
    assert.deepEqual(runtimeSpecs(src), ["@wolfpack/client", "/api/y"]);
  });
});

function resolveLocal(from: string, spec: string): string | undefined {
  if (!spec.startsWith(".")) return undefined;
  const base = resolve(dirname(from), spec);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) if (existsSync(c) && /\.tsx?$/.test(c)) return c;
  return undefined;
}

describe("the new shell's import graph", () => {
  it("reaches no retired mode: relay, single-Mac, hub-auth, response cache, console-client modes, mock SDK", () => {
    const seen = new Set<string>();
    const bad: string[] = [];
    const walk = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const spec of runtimeSpecs(readFileSync(file, "utf8"))) {
        if (isForbidden(spec)) bad.push(`${file.replace(root, "")} -> ${spec}`);
        const next = resolveLocal(file, spec);
        if (next) walk(next);
      }
    };
    walk(resolve(root, "static-shell/app/page.tsx"));
    walk(resolve(root, "static-shell/app/layout.tsx"));
    assert.ok(seen.size > 3, "the walk found the shell's files");
    assert.deepEqual(bad, []);
  });
});
