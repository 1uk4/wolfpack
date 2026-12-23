// Fails when a private term appears in a file of the public export (work-wolfpack-8sYhoas).
//   node scripts/check-private-terms.mjs [--root <dir>] [--denylist <file>] [--file <path>]...
// The denylist (--denylist, or WOLFPACK_PRIVATE_TERMS) is private and not part of the export, so there is no default path:
// when none is given or the file is missing this prints a notice and exits 0. One rule per line: `label <TAB> regex [<TAB> allow-glob,allow-glob]`.
// A `(?i)` prefix makes the regex case-insensitive; `#` starts a comment. Output is `file:line: match (label)`: never the regex.
// The file list is publicExportFiles(root) unless --file is given (tests).
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publicExportFiles } from "./public-export.mjs";

/** Rules from the denylist text. */
export function parseDenylist(text) {
  const rules = [];
  for (const [i, raw] of text.split("\n").entries()) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    const [label, pattern, allow = ""] = raw.split("\t");
    if (!label || !pattern) throw new Error(`denylist line ${i + 1}: expected "label<TAB>regex[<TAB>allow-globs]"`);
    const ci = pattern.startsWith("(?i)");
    let re;
    try {
      re = new RegExp(ci ? pattern.slice(4) : pattern, ci ? "i" : "");
    } catch {
      throw new Error(`denylist line ${i + 1}: invalid pattern`); // never the pattern itself
    }
    rules.push({
      label: label.trim(),
      re,
      allow: allow
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    });
  }
  return rules;
}

function main(argv) {
  let root = process.cwd();
  let denylist = process.env.WOLFPACK_PRIVATE_TERMS || "";
  const explicit = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root") root = resolve(argv[++i]);
    else if (argv[i] === "--denylist") denylist = resolve(argv[++i]);
    else if (argv[i] === "--file") explicit.push(argv[++i]);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!denylist || !existsSync(denylist)) {
    console.log("check-private-terms: no denylist file, nothing to check");
    return 0;
  }
  const rules = parseDenylist(readFileSync(denylist, "utf8"));
  const files = explicit.length ? explicit : publicExportFiles(root);
  const hits = [];
  const unreadable = [];
  for (const given of files) {
    const abs = resolve(root, given);
    const rel = relative(root, abs);
    const f = rel && !rel.startsWith("..") ? rel : given;
    let buf;
    try {
      buf = readFileSync(abs);
    } catch {
      if (explicit.length) unreadable.push(given); // an explicitly named file must be readable
      continue; // else: deleted in the working tree
    }
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    const active = rules.filter((r) => !isAllowed(f, r.allow));
    if (!active.length) continue;
    for (const [n, line] of buf.toString("utf8").split("\n").entries()) {
      for (const r of active) {
        const m = r.re.exec(line);
        if (m) hits.push(`${f}:${n + 1}: ${m[0]} (${r.label})`);
      }
    }
  }
  if (unreadable.length) {
    console.error(`check-private-terms: cannot read ${unreadable.join(", ")}`);
    return 1;
  }
  if (hits.length) {
    console.error(hits.join("\n"));
    console.error(`check-private-terms: ${hits.length} private term(s) in the public export`);
    return 1;
  }
  console.log(`check-private-terms: ${files.length} files clean`);
  return 0;
}

import { isExcluded } from "./public-export.mjs";
function isAllowed(file, globs) {
  return globs.length > 0 && isExcluded(file, globs);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
