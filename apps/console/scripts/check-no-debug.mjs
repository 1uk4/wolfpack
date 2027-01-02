#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MARKS = ["/__debug/", "wp-debug:"];
const out = process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../static-shell/out");
const files = existsSync(out) ? readdirSync(out, { recursive: true }).filter((f) => /\.(js|html)$/.test(f)) : [];
const leaks = files.filter((f) => {
  const text = readFileSync(path.join(out, f), "utf8");
  return MARKS.some((mark) => text.includes(mark));
});
if (!files.length) console.error(`check-no-debug: no built files in ${out}`);
for (const f of leaks) console.error(`check-no-debug: preview debug code in ${f}`);
if (!files.length || leaks.length) process.exit(1);
console.log(`check-no-debug: ${files.length} files, no preview debug code`);
