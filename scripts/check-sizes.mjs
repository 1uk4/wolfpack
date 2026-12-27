#!/usr/bin/env node
// File and folder size check (docs: packages/agents/standards/code-layout.md).
//   node scripts/check-sizes.mjs [repo-path]    exits 1 on errors or big folders
// Covers packages/, apps/ and scripts/, without what git ignores (build output). scripts/size-baseline.json lists today's oversize files and folders (with a reason); they may not grow.
// Non-test source files: over 1000 lines is an error, over 500 a warning. A folder with more than 25 source files is listed.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceFiles } from "./walk-source.mjs";

export const HARD = 1000;
export const SOFT = 500;
export const MAX_FOLDER = 25;

const lines = (p) => {
  const t = readFileSync(p, "utf8");
  return t === "" ? 0 : t.split("\n").length - (t.endsWith("\n") ? 1 : 0);
};

/** Tracked files plus new ones git does not ignore; undefined, so every file counts, when git fails or lists none (no checkout, or an ignored folder of another repo). */
function gitFiles(root) {
  try {
    const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
    const out = execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
    return out ? new Set(out.split("\0")) : undefined;
  } catch {
    return undefined;
  }
}

export function checkSizes(root, baseline = {}) {
  const known = gitFiles(root);
  const files = sourceFiles(root, { dirs: ["packages", "apps", "scripts"] }).filter((f) => !known || known.has(f));
  const errors = [],
    warnings = [],
    count = new Map();
  for (const f of files) {
    const n = lines(`${root}/${f}`);
    if (n > HARD) {
      if (n > (baseline.files?.[f]?.lines ?? 0)) errors.push({ file: f, lines: n });
    } else if (n > SOFT) warnings.push({ file: f, lines: n });
    count.set(dirname(f), (count.get(dirname(f)) ?? 0) + 1);
  }
  const folders = [...count].filter(([dir, n]) => n > MAX_FOLDER && n > (baseline.folders?.[dir]?.files ?? 0)).map(([dir, files]) => ({ dir, files }));
  const byLines = (a, b) => b.lines - a.lines;
  return { errors: errors.sort(byLines), warnings: warnings.sort(byLines), folders: folders.sort((a, b) => b.files - a.files) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const root = args.find((a) => !a.startsWith("--")) ?? ".";
  const bp = `${root}/scripts/size-baseline.json`;
  const r = checkSizes(root, existsSync(bp) ? JSON.parse(readFileSync(bp, "utf8")) : {});
  for (const e of r.errors) console.log(`error: ${e.file} has ${e.lines} lines (limit ${HARD})`);
  for (const w of r.warnings) console.log(`warning: ${w.file} has ${w.lines} lines (soft limit ${SOFT})`);
  for (const f of r.folders) console.log(`folder: ${f.dir} has ${f.files} source files (limit ${MAX_FOLDER})`);
  console.log(`${r.errors.length} file(s) over ${HARD}, ${r.warnings.length} over ${SOFT}, ${r.folders.length} folder(s) over ${MAX_FOLDER}`);
  process.exit(r.errors.length || r.folders.length ? 1 : 0);
}
