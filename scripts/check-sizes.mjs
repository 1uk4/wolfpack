#!/usr/bin/env node
// File and folder size check (docs: packages/agents/standards/code-layout.md).
//   node scripts/check-sizes.mjs [repo-path] [--strict]    warn mode exits 0; --strict exits 1 on errors or big folders
// Non-test source files: over 1000 lines is an error, over 500 a warning. A folder with more than 25 source files is listed.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceFiles } from "./walk-source.mjs";

export const HARD = 1000;
export const SOFT = 500;
export const MAX_FOLDER = 25;

const lines = (p) => { const t = readFileSync(p, "utf8"); return t === "" ? 0 : t.split("\n").length - (t.endsWith("\n") ? 1 : 0); };

export function checkSizes(root) {
  const files = sourceFiles(root);
  const errors = [], warnings = [], count = new Map();
  for (const f of files) {
    const n = lines(`${root}/${f}`);
    if (n > HARD) errors.push({ file: f, lines: n });
    else if (n > SOFT) warnings.push({ file: f, lines: n });
    count.set(dirname(f), (count.get(dirname(f)) ?? 0) + 1);
  }
  const folders = [...count].filter(([, n]) => n > MAX_FOLDER).map(([dir, files]) => ({ dir, files }));
  const byLines = (a, b) => b.lines - a.lines;
  return { errors: errors.sort(byLines), warnings: warnings.sort(byLines), folders: folders.sort((a, b) => b.files - a.files) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const strict = args.includes("--strict");
  const root = args.find((a) => !a.startsWith("--")) ?? ".";
  const r = checkSizes(root);
  for (const e of r.errors) console.log(`error: ${e.file} has ${e.lines} lines (limit ${HARD})`);
  for (const w of r.warnings) console.log(`warning: ${w.file} has ${w.lines} lines (soft limit ${SOFT})`);
  for (const f of r.folders) console.log(`folder: ${f.dir} has ${f.files} source files (limit ${MAX_FOLDER})`);
  console.log(`${r.errors.length} file(s) over ${HARD}, ${r.warnings.length} over ${SOFT}, ${r.folders.length} folder(s) over ${MAX_FOLDER}${strict ? "" : " (warn mode)"}`);
  process.exit(strict && (r.errors.length || r.folders.length) ? 1 : 0);
}
