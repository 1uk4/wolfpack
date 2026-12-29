// Shared by check-imports.mjs and check-sizes.mjs: lists non-test source files under packages/* (check-sizes adds apps/ and scripts/).
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SOURCE = /\.(ts|tsx|mts|js|mjs|cjs)$/;
const TEST = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\//;
const SKIP = new Set(["dist", "node_modules", ".next"]);

/** True for a test file or a file in a testing/ helper folder. */
export function isTestOnly(path) {
  return TEST.test(path) || /(^|\/)testing\//.test(path);
}

/** Paths (relative to root, "/" separated) of source files under the given top dirs (default packages/); tests only with includeTests; .d.ts and __fixtures__ only with everything. */
export function sourceFiles(root, { includeTests = false, everything = false, dirs = ["packages"] } = {}) {
  const out = [];
  const walk = (rel) => {
    for (const name of readdirSync(join(root, rel))) {
      if (SKIP.has(name) || (!everything && name === "__fixtures__")) continue;
      const r = `${rel}/${name}`;
      if (statSync(join(root, r)).isDirectory()) walk(r);
      else if (SOURCE.test(name) && (everything || !name.endsWith(".d.ts")) && (includeTests || !TEST.test(r))) out.push(r);
    }
  };
  for (const d of dirs) {
    try {
      walk(d);
    } catch {
      /* dir absent */
    }
  }
  return out;
}
