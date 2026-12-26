import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const dir = dirname(fileURLToPath(import.meta.url));
const walk = (d: string): string[] =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [join(d, e.name)] : [],
  );
const FS_IMPORT =
  /^\s*(?:import|export)\b[^;'"]*?\bfrom\s*["'](?:node:)?fs(?:\/promises)?["']|^\s*import\s*["'](?:node:)?fs(?:\/promises)?["']|\b(?:import|require)\s*\(\s*["'](?:node:)?fs(?:\/promises)?["']\s*\)/m;
const ATOMIC_IMPORT = /^\s*(?:import|export)\s*(?:type\s*)?\{[^}]*\bwriteFileAtomic\b[^}]*\}\s*from\s*["']@wolfpack\/memory(?:\/[^"']*)?["']/m;
const touchesDisk = (f: string): boolean => {
  const t = readFileSync(f, "utf8");
  return FS_IMPORT.test(t) || ATOMIC_IMPORT.test(t);
};

it("no service reads or writes the disk directly: it goes through a port", () => {
  const hits = walk(dir)
    .filter(touchesDisk)
    .map((f) => relative(dir, f));
  expect(hits.sort()).toEqual([]);
});

it("the patterns catch static, side-effect, dynamic and require imports, and ignore comments", () => {
  for (const src of [
    'import { readFileSync } from "node:fs";',
    'import * as fs from "fs/promises";',
    'export { stat } from "node:fs";',
    'import "node:fs";',
    'const fs = await import("node:fs");',
    'const fs = require("fs");',
  ])
    expect(FS_IMPORT.test(src), src).toBe(true);
  expect(ATOMIC_IMPORT.test('import { readText, writeFileAtomic } from "@wolfpack/memory";')).toBe(true);
  expect(FS_IMPORT.test("// written atomically via node:fs (writeFileAtomic)") || ATOMIC_IMPORT.test("// writeFileAtomic")).toBe(false);
});
