#!/usr/bin/env node
// Repo layout rules (docs: packages/agents/standards/code-layout.md).
//   node scripts/check-layout.mjs [repo-path]    exits 1 on a violation
// Checks: fixed top-level dirs, apps/ set, scripts/ allowlist and glue size cap, one decisions folder with unique ADR numbers.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const TOP_DIRS = ["apps", "packages", "deploy", "docs", "scripts", "brand", "licenses"];
export const APPS = ["console", "desktop"];
export const DECISIONS = "docs/architecture/decisions";
export const GLUE_MAX = 150;
// Forwarding shims, allowed until the next stable release.
export const SHIMS = ["scripts/runtime-update.mjs", "scripts/stack.mjs", "scripts/runtime-preview.mjs"];
const BANNED = /^scripts\/(runtime-|dev-stack|stack|gen-)/;
// Scripts over GLUE_MAX lines that are allowed, with the reason.
export const BIG_GLUE = {
  "scripts/auto-update.mjs": "release: the auto-updater installed on hosts",
  "scripts/auto-update-mac.mjs": "release: the Mac auto-updater",
  "scripts/merge-green.mjs": "CI: merges a green PR",
  "scripts/check-deps.mjs": "CI check: dependency guard",
  "scripts/affected.mjs": "CI: selects the affected workspaces",
  "scripts/stable-manifest.mjs": "release: builds the stable update manifest",
};

const lineCount = (t) => (t === "" ? 0 : t.split("\n").length - (t.endsWith("\n") ? 1 : 0));

/** files: tracked paths; read(path) returns file text. Returns error strings. */
export function checkLayout(files, read) {
  const errs = [];
  const top = new Set(files.map((f) => f.split("/")[0]).filter((s, i, a) => files.some((f) => f.split("/")[0] === s && f.includes("/"))));
  for (const d of top) if (!d.startsWith(".") && !TOP_DIRS.includes(d)) errs.push(`top-level dir "${d}" is not allowed (allowed: ${TOP_DIRS.join(", ")})`);
  const apps = new Set(files.filter((f) => f.startsWith("apps/") && f.split("/").length > 2).map((f) => f.split("/")[1]));
  for (const a of apps) if (!APPS.includes(a)) errs.push(`apps/${a}: apps/ holds runnable end-user apps only (${APPS.join(", ")}); move it to packages/`);
  for (const f of files) {
    if (!f.startsWith("scripts/") || f.split("/").length !== 2) continue;
    if (BANNED.test(f) && !SHIMS.includes(f)) errs.push(`${f}: runtime/stack/gen scripts do not belong in scripts/`);
    if (!/\.(mjs|sh)$/.test(f) || /\.test\./.test(f)) continue;
    const n = lineCount(read(f));
    if (n > GLUE_MAX && !BIG_GLUE[f])
      errs.push(`${f}: ${n} lines, scripts/ is small glue (limit ${GLUE_MAX}); add it to BIG_GLUE with a reason only if it is a CI check or release script`);
  }
  const adr = files.filter((f) => /(^|\/)decisions\/[^/]+\.md$/.test(f));
  const seen = new Map();
  for (const f of adr) {
    if (!f.startsWith(`${DECISIONS}/`)) {
      errs.push(`${f}: decisions live only in ${DECISIONS}`);
      continue;
    }
    const m = /^(\d{4})-/.exec(f.slice(DECISIONS.length + 1));
    if (!m) {
      errs.push(`${f}: decision file name must start with a 4-digit number`);
      continue;
    }
    if (seen.has(m[1])) errs.push(`${f}: number ${m[1]} is already used by ${seen.get(m[1])}`);
    else seen.set(m[1], f);
  }
  return errs;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? ".";
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\n")
    .filter(Boolean);
  const { readFileSync } = await import("node:fs");
  const errs = checkLayout(files, (f) => readFileSync(`${root}/${f}`, "utf8"));
  for (const e of errs) console.log(`error: ${e}`);
  console.log(`${errs.length} layout violation(s)`);
  process.exit(errs.length ? 1 : 0);
}
