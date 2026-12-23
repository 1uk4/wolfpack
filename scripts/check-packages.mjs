#!/usr/bin/env node
// Package manifests (docs: packages/agents/standards/code-layout.md).
//   node scripts/check-packages.mjs [repo-path]    exits 1 on a violation
// Every packages/* and apps/* package: @wolfpack/ name, license field, private, type, engines, exports (apps exempt), README.md.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Packages without a license field today, with the reason. The value of license is never checked.
export const NO_LICENSE = { "packages/browser-extension": "ships under the store listing terms, not the repo licence" };

export function checkPackages(root) {
  const errs = [];
  for (const top of ["packages", "apps"]) {
    let names = [];
    try {
      names = readdirSync(join(root, top), { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch {
      continue;
    }
    // In a git checkout only directories with tracked files count: leftover build output or caches are not packages.
    try {
      const tracked = new Set(
        execFileSync("git", ["ls-files", "--", top], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
          .split("\n")
          .filter(Boolean)
          .map((f) => f.split("/")[1]),
      );
      if (tracked.size) names = names.filter((n) => tracked.has(n));
    } catch {
      /* not a git checkout: every directory counts */
    }
    for (const n of names) {
      const dir = `${top}/${n}`;
      const pj = join(root, dir, "package.json");
      if (!existsSync(pj)) {
        errs.push(`${dir}: no package.json`);
        continue;
      }
      const p = JSON.parse(readFileSync(pj, "utf8"));
      if (typeof p.name !== "string" || !p.name.startsWith("@wolfpack/")) errs.push(`${dir}: name must start with @wolfpack/`);
      if (p.license === undefined && !NO_LICENSE[dir]) errs.push(`${dir}: license field missing`);
      if (p.private !== true) errs.push(`${dir}: private must be true`);
      if (!p.type) errs.push(`${dir}: type missing`);
      if (!p.engines) errs.push(`${dir}: engines missing`);
      if (top === "packages" && !p.exports) errs.push(`${dir}: exports missing`);
      if (!existsSync(join(root, dir, "README.md"))) errs.push(`${dir}: README.md missing`);
    }
  }
  return errs;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errs = checkPackages(process.argv[2] ?? ".");
  for (const e of errs) console.log(`error: ${e}`);
  console.log(`${errs.length} package violation(s)`);
  process.exit(errs.length ? 1 : 0);
}
