#!/usr/bin/env node
// Test placement (docs: packages/agents/standards/code-layout.md).
//   node scripts/check-tests.mjs [repo-path]    exits 1 on a tests/, test/, __tests__/ or fixtures/ folder
// Tests sit next to their source; fixtures live only in __fixtures__.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BAD = /(^|\/)(tests?|__tests__|fixtures)\//;

export function checkTests(files) {
  return files.filter((f) => BAD.test(f.replace(/\/__fixtures__\/.*/, "/__fixtures__/")) && !/(^|\/)__fixtures__\//.test(f));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? ".";
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\n")
    .filter(Boolean);
  const bad = checkTests(files);
  for (const f of bad) console.log(`error: ${f}: tests sit next to source, fixtures go in __fixtures__`);
  console.log(`${bad.length} misplaced test/fixture file(s)`);
  process.exit(bad.length ? 1 : 0);
}
