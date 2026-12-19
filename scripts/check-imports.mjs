#!/usr/bin/env node
// Down-only import check: a package may import only packages in a lower layer (docs: packages/agents/standards/code-layout.md).
//   node scripts/check-imports.mjs [repo-path] [--strict]    warn mode exits 0; --strict exits 1 on any violation
// Package level only; folder layers are added here when a package gets the layered folders.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isTestOnly, sourceFiles } from "./walk-source.mjs";

/** Lowest layer first. Packages in one group must not import each other. */
export const PACKAGE_LAYERS = [
  ["work", "usage", "agents"],
  ["protocol"],
  ["kb-core", "client", "workspaces"],
  ["engine"],
  // The kb split (lane 3): store, then read, then curate; kb is the package being split.
  ["kb-store"],
  ["kb-read"],
  ["kb-curate"],
  ["kb"], // the compatibility barrel over the three
  ["memory"],
  // The daemons are peers: none may import another.
  ["hubd", "harness", "workerd"],
  ["cli"],
  ["devtools"],
];

// Static imports, re-exports, dynamic import() and require().
const FROM = /(?:from|import\s*\(|import|require\s*\()\s*["']@wolfpack\/([a-z0-9-]+)/g;

/**
 * Imports that point up or across a layer. A test file or a testing/ helper may import such a
 * package when it is a devDependency (e.g. a real-hub integration rig): those land in testOnly.
 */
export function scanImports(root, layers = PACKAGE_LAYERS) {
  const rank = new Map(layers.flatMap((g, i) => g.map((p) => [p, i])));
  const devDeps = new Map();
  const devDepsOf = (pkg) => {
    if (!devDeps.has(pkg)) {
      let d = {};
      try { d = JSON.parse(readFileSync(`${root}/packages/${pkg}/package.json`, "utf8")).devDependencies ?? {}; } catch { /* no package.json */ }
      devDeps.set(pkg, d);
    }
    return devDeps.get(pkg);
  };
  const violations = [];
  const testOnly = [];
  for (const file of sourceFiles(root, { includeTests: true })) {
    const pkg = file.split("/")[1];
    if (!rank.has(pkg)) continue;
    const text = readFileSync(`${root}/${file}`, "utf8");
    for (const m of text.matchAll(FROM)) {
      const to = m[1];
      if (to === pkg || !rank.has(to) || rank.get(to) < rank.get(pkg)) continue;
      const hit = { from: pkg, to, file };
      if (isTestOnly(file) && `@wolfpack/${to}` in devDepsOf(pkg)) testOnly.push(hit);
      else violations.push(hit);
    }
  }
  return { violations, testOnly };
}

/** The violations only (see scanImports). */
export function checkImports(root, layers = PACKAGE_LAYERS) {
  return scanImports(root, layers).violations;
}

const byPair = (list) => {
  const pairs = new Map();
  for (const x of list) pairs.set(`${x.from} -> ${x.to}`, (pairs.get(`${x.from} -> ${x.to}`) ?? 0) + 1);
  return pairs;
};
const files = (n) => `${n} file${n === 1 ? "" : "s"}`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const strict = args.includes("--strict");
  const root = args.find((a) => !a.startsWith("--")) ?? ".";
  const { violations: v, testOnly } = scanImports(root);
  const pairs = byPair(v);
  for (const [k, n] of pairs) console.log(`upward import ${k} (${files(n)})`);
  for (const [k, n] of byPair(testOnly)) console.log(`test-only ${k} (${files(n)}, devDependency; allowed)`);
  console.log(`${v.length} upward import(s) in ${pairs.size} package pair(s)${strict ? "" : " (warn mode)"}`);
  process.exit(strict && v.length ? 1 : 0);
}
