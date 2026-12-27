#!/usr/bin/env node
// UI guard (ADR 0116, work-wolfpack-RnXVVtm): flags raw colours, full-screen surfaces without safe-area utilities, raw range/select/switch, max-w-*, arbitrary z-[N] outside shared/ui.
// Warn-only (exit 0). `--strict` exits 1 on NEW offenders. The allowlist (check-ui.allow.json) holds today's counts per file and rule and may only shrink.
// Usage: node scripts/check-ui.mjs [--strict] [--update [--allow-grow]] [--root <console dir>] [--allow <file>]
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(n);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) {
    console.error(`${n} needs a value`);
    process.exit(2);
  }
  return v;
};
const root = opt("--root") ?? join(here, "..");
const allowPath = opt("--allow") ?? join(here, "check-ui.allow.json");
const strict = args.includes("--strict");
const update = args.includes("--update");
const allowGrow = args.includes("--allow-grow");

// Exempt: the primitives and tokens themselves, plus the graph canvas colour model, which legitimately holds palettes.
const EXEMPT_DIRS = ["src/shared/ui/", "src/shared/theme/", "src/shared/design/"];
const SKIP_FILES = new Set(["src/systems/graph/model/dep-palette.ts", "src/systems/graph/model/thread-color.ts", "src/systems/graph/model/wolf-color.ts"]);

const PALETTE = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const RULES = [
  ["raw-colour", /#[0-9a-fA-F]{3}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{8}\b|\b(?:rgba?|hsla?)\(/, "raw colour literal: use a token"],
  [
    "tw-arbitrary-colour",
    /\b(?:text|bg|border|ring|fill|stroke|from|to|via|divide|outline)-\[(?:#|rgb|hsl|oklch|color)/,
    "arbitrary Tailwind colour: use a token",
  ],
  [
    "tw-palette-colour",
    new RegExp(`\\b(?:text|bg|border|ring|fill|stroke|from|to|via|divide|outline)-(?:${PALETTE}|black|white)-\\d{2,3}\\b`),
    "palette colour: use a token",
  ],
  ["raw-range", /type=["']range["']/, "raw range input: use shared/ui Slider"],
  ["raw-select", /<select\b/, "raw <select>: use shared/ui Select"],
  ["raw-switch", /role=["']switch["']/, "raw switch: use shared/ui Switch"],
  ["max-w", /\bmax-w-(?!full\b|none\b)[\w\[\]./-]+/, "max-w on a container: let the page primitive set width"],
  ["z-arbitrary", /\bz-\[-?\d+\]/, "arbitrary z: use the z-layers scale"],
];

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

const src = join(root, "src");
const found = []; // {file, line, rule, msg}
if (existsSync(src)) {
  for (const abs of walk(src)) {
    const file = relative(root, abs).split("\\").join("/");
    if (EXEMPT_DIRS.some((d) => file.startsWith(d)) || SKIP_FILES.has(file)) continue;
    const lines = readFileSync(abs, "utf8").split("\n");
    // Full-screen fixed surfaces must use the safe-area utilities (pt-safe, pb-safe, px-safe, --safe-*) somewhere in the file; a pure backdrop says so with data-safe-backdrop.
    const SURFACE = /\bfixed inset-0\b|\bh-screen\b|\bh-dvh\b|\b100vh\b/;
    const SAFE = /\b(?:pt|pb|px|pl|pr)-safe\b|--safe-|safe-area-inset|data-safe-backdrop/;
    const body = lines.join("\n");
    if (!SAFE.test(body))
      lines.forEach((text, i) => {
        if (SURFACE.test(text))
          found.push({
            file,
            line: i + 1,
            rule: "safe-area",
            msg: "full-screen surface without a safe-area utility: use pt-safe/pb-safe/px-safe (data-safe-backdrop for a pure backdrop)",
          });
      });
    lines.forEach((text, i) => {
      for (const [rule, re, msg] of RULES) if (re.test(text)) found.push({ file, line: i + 1, rule, msg });
    });
    // "use client" must be the first statement (only blank lines and comments before it), or Next refuses to build.
    let inBlock = false,
      first = -1;
    for (let i = 0; i < lines.length && first < 0; i++) {
      const t = lines[i].trim();
      if (inBlock) {
        if (t.includes("*/")) inBlock = false;
        continue;
      }
      if (t === "" || t.startsWith("//")) continue;
      if (t.startsWith("/*")) {
        if (!t.includes("*/")) inBlock = true;
        continue;
      }
      first = i;
    }
    lines.forEach((text, i) => {
      if (/^\s*["']use client["'];?\s*$/.test(text) && i !== first)
        found.push({ file, line: i + 1, rule: "use-client-first", msg: '"use client" must be the first statement in the file' });
    });
  }
}

const counts = {};
for (const f of found) (counts[f.file] ??= {})[f.rule] = (counts[f.file][f.rule] ?? 0) + 1;
const allow = existsSync(allowPath) ? JSON.parse(readFileSync(allowPath, "utf8")) : {};

if (update) {
  const next = {};
  for (const [file, rules] of Object.entries(counts)) {
    for (const [rule, n] of Object.entries(rules)) {
      const old = allow[file]?.[rule] ?? 0;
      if (n > old && !allowGrow) {
        console.error(`refusing to grow the allowlist: ${file} ${rule} ${old} -> ${n} (pass --allow-grow to override)`);
        process.exit(1);
      }
      (next[file] ??= {})[rule] = n;
    }
  }
  const sorted = Object.fromEntries(
    Object.keys(next)
      .sort()
      .map((k) => [k, next[k]]),
  );
  writeFileSync(allowPath, JSON.stringify(sorted, null, "\t") + "\n");
  console.log(`allowlist written: ${Object.keys(sorted).length} files`);
  process.exit(0);
}

let fresh = 0;
const seen = {};
for (const f of found) {
  const k = `${f.file}\0${f.rule}`;
  seen[k] = (seen[k] ?? 0) + 1;
  if (seen[k] > (allow[f.file]?.[f.rule] ?? 0)) {
    fresh++;
    console.log(`${f.file}:${f.line} ${f.rule} ${f.msg}`);
  }
}
let stale = 0;
for (const file of Object.keys(allow))
  if (!existsSync(join(root, file))) {
    stale++;
    console.log(`stale: ${file} is in the allowlist but no longer exists; run --update to drop it`);
  }
for (const [file, rules] of Object.entries(allow))
  for (const [rule, n] of Object.entries(rules)) {
    const now = counts[file]?.[rule] ?? 0;
    if (now < n) console.log(`note: ${file} ${rule} is down to ${now} (allowlisted ${n}); run --update to lower the allowlist`);
  }
const total = Object.values(counts).reduce((a, r) => a + Object.values(r).reduce((x, y) => x + y, 0), 0);
console.log(`check-ui: ${fresh} new offender(s), ${total} total, ${total - fresh} allowlisted`);
process.exit(strict && (fresh > 0 || stale > 0) ? 1 : 0);
