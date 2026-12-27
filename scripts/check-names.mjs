#!/usr/bin/env node
// Kebab-case names (docs: packages/agents/standards/code-layout.md).
//   node scripts/check-names.mjs [repo-path]    exits 1 on a tracked path with a non-kebab segment
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)*$/;
const SEGMENT_EXEMPT =
  /^(README.*|AGENTS\.md|CLAUDE\.md|LICENSE.*|NOTICE|CHANGELOG.*|CODE_OF_CONDUCT\.md|CONTRIBUTING\.md|SECURITY\.md|RUNBOOK\.md|Dockerfile.*|[a-z0-9-]+@\.service|__[a-z]+__|\..*)$/;
// Path-level exemptions, each with a reason.
const PATH_EXEMPT = [
  /(^|\/)__fixtures__\//, // fixtures keep the names of what they imitate
  /^\.github\//, // GitHub-mandated names
  /^licenses\/[^/]+\.txt$/, // upstream licence file names
  /^apps\/desktop\/electron\/tray\/trayTemplate[^/]*\.png$/, // macOS template-image naming
  /^apps\/desktop\/build\/icon\.icon\//, // Apple icon bundle
];

export function checkNames(files) {
  const bad = [];
  for (const f of files) {
    if (PATH_EXEMPT.some((r) => r.test(f))) continue;
    const seg = f.split("/").find((s) => !SEGMENT_EXEMPT.test(s) && !KEBAB.test(s));
    if (seg !== undefined) bad.push({ file: f, segment: seg });
  }
  return bad;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? ".";
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\n")
    .filter(Boolean);
  const bad = checkNames(files);
  for (const b of bad) console.log(`error: ${b.file}: "${b.segment}" is not kebab-case`);
  console.log(`${bad.length} non-kebab path(s)`);
  process.exit(bad.length ? 1 : 0);
}
