// Shared by check-imports.mjs and check-sizes.mjs: lists non-test source files under packages/*.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SOURCE = /\.(ts|tsx|mts|js|mjs|cjs)$/;
const TEST = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\//;
const SKIP = new Set(["dist", "node_modules", ".next", "fixtures"]);

/** Paths (relative to root, "/" separated) of non-test source files under packages/. */
export function sourceFiles(root) {
  const out = [];
  const walk = (rel) => {
    for (const name of readdirSync(join(root, rel))) {
      if (SKIP.has(name)) continue;
      const r = `${rel}/${name}`;
      if (statSync(join(root, r)).isDirectory()) walk(r);
      else if (SOURCE.test(name) && !name.endsWith(".d.ts") && !TEST.test(r)) out.push(r);
    }
  };
  try { walk("packages"); } catch { /* no packages dir */ }
  return out;
}
