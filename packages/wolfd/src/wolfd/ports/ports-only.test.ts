import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set(["adapters", "testing", "bin", "node_modules"]);
const FORBIDDEN = /^@wolfpack\/(client|memory|workspaces|usage|kb-core|kb-read|kb-store|kb-curate)(\/|$)/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return SKIP_DIRS.has(name) ? [] : sources(p);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") && !(dir === root && name === "run.ts") ? [p] : [];
  });
}

/** Runtime imports: `import … from`, `export … from` and bare `import "…"`, minus `import type` and `import { type A }` forms. `typeof import("…")` is a type. */
function runtimeImports(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/^(import|export)\s+(type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/gms)) {
    const names = /^\{([^}]*)\}$/
      .exec(m[3]!.trim())?.[1]
      ?.split(",")
      .map((n) => n.trim())
      .filter(Boolean);
    if (!m[2] && !(names && names.length > 0 && names.every((n) => n.startsWith("type ")))) out.push(m[4]!);
  }
  for (const m of src.matchAll(/^import\s+["']([^"']+)["']/gm)) out.push(m[1]!);
  return out;
}

describe("wolfd services import ports only", () => {
  it("no runtime import of client, memory, workspaces, usage or kb-* outside adapters, testing, run.ts and bin", () => {
    const bad = sources(root).flatMap((f) =>
      runtimeImports(readFileSync(f, "utf8"))
        .filter((s) => FORBIDDEN.test(s))
        .map((s) => `${relative(root, f)} -> ${s}`),
    );
    expect(bad).toEqual([]);
  });
});
