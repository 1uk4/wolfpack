#!/usr/bin/env node
// Down-only import check: a package may import only packages in a lower layer (docs: packages/agents/standards/code-layout.md).
//   node scripts/check-imports.mjs [repo-path] [--strict]    warn mode exits 0; --strict exits 1 on any violation
// Package level only; folder layers are added here when a package gets the layered folders.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sourceFiles } from "./walk-source.mjs";

/** Lowest layer first. Packages in one group must not import each other. */
export const PACKAGE_LAYERS = [
  ["work", "usage", "agents"],
  ["protocol"],
  ["kb-core", "graph", "client", "workspaces"],
  ["engine"],
  ["kb"],
  ["memory"],
  // The daemons are peers: none may import another.
  ["hubd", "harness", "workerd"],
  ["cli"],
  ["devtools"],
];

// Static imports, re-exports, dynamic import() and require().
const FROM = /(?:from|import\s*\(|import|require\s*\()\s*["']@wolfpack\/([a-z0-9-]+)/g;

export function checkImports(root, layers = PACKAGE_LAYERS) {
  const rank = new Map(layers.flatMap((g, i) => g.map((p) => [p, i])));
  const violations = [];
  for (const file of sourceFiles(root)) {
    const pkg = file.split("/")[1];
    if (!rank.has(pkg)) continue;
    const text = readFileSync(`${root}/${file}`, "utf8");
    for (const m of text.matchAll(FROM)) {
      const to = m[1];
      if (to === pkg || !rank.has(to)) continue;
      if (rank.get(to) >= rank.get(pkg)) violations.push({ from: pkg, to, file });
    }
  }
  return violations;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const strict = args.includes("--strict");
  const root = args.find((a) => !a.startsWith("--")) ?? ".";
  const v = checkImports(root);
  const pairs = new Map();
  for (const x of v) pairs.set(`${x.from} -> ${x.to}`, (pairs.get(`${x.from} -> ${x.to}`) ?? 0) + 1);
  for (const [k, n] of pairs) console.log(`upward import ${k} (${n} file${n === 1 ? "" : "s"})`);
  console.log(`${v.length} upward import(s) in ${pairs.size} package pair(s)${strict ? "" : " (warn mode)"}`);
  process.exit(strict && v.length ? 1 : 0);
}
