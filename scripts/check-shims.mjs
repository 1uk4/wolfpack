#!/usr/bin/env node
// Re-export shim check: a non-test source file under packages/*/src whose only statements are re-exports
// (`export … from`) is a temporary shim and fails. Allowed: folder index.* barrels and the package entry files named in package.json "exports"/"main".
//   node scripts/check-shims.mjs [repo-path]    exits 1 on any shim
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sourceFiles } from "./walk-source.mjs";

const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
const stem = (p) =>
  p
    .replace(/^\.\//, "")
    .replace(/^dist\//, "src/")
    .replace(/\.(d\.ts|[cm]?[jt]sx?)$/, "");

function entryStems(root, pkg) {
  const out = new Set();
  let json = {};
  try {
    json = JSON.parse(readFileSync(`${root}/packages/${pkg}/package.json`, "utf8"));
  } catch {
    return out;
  }
  const visit = (v) => {
    if (typeof v === "string") out.add(stem(v));
    else if (v && typeof v === "object") Object.values(v).forEach(visit);
  };
  visit(json.exports);
  if (json.main) visit(json.main);
  return out;
}

/** True when every statement in the source is a re-export (and there is at least one). */
export function isOnlyReExports(text) {
  const body = strip(text).trim();
  if (!body) return false;
  const stmts = body
    .split(/;\s*(?:\n|$)|\n(?=\s*export\b)/)
    .map((s) => s.trim())
    .filter(Boolean);
  return stmts.length > 0 && stmts.every((s) => /^export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+["'][^"']+["']$/.test(s.replace(/\s+/g, " ")));
}

export function checkShims(root) {
  const entries = new Map();
  const shims = [];
  for (const file of sourceFiles(root)) {
    const [, pkg, src] = file.split("/");
    if (src !== "src") continue;
    if (/(^|\/)index\.[cm]?[jt]sx?$/.test(file)) continue;
    if (!entries.has(pkg)) entries.set(pkg, entryStems(root, pkg));
    if (entries.get(pkg).has(stem(file.split("/").slice(2).join("/")))) continue;
    if (isOnlyReExports(readFileSync(`${root}/${file}`, "utf8"))) shims.push(file);
  }
  return shims;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? ".";
  const shims = checkShims(root);
  for (const f of shims) console.log(`re-export shim: ${f} (repoint importers and delete it; allowed only: folder index barrels and package entry files)`);
  console.log(`${shims.length} re-export shim(s)`);
  process.exit(shims.length ? 1 : 0);
}
