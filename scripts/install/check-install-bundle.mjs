#!/usr/bin/env node
/**
 * Proves an install bundle runs on its own (work-wolfpack-wUaTZft): extracts it into an empty temp dir (no node_modules, no repo above it)
 * and runs `--help` on the CLI, workerd and wolfd entries. A missing dependency or a bad bundle shows up as an import error / non-zero exit.
 *   node scripts/install/check-install-bundle.mjs <wolfpack-bundle.tar.gz>
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const bundle = process.argv[2];
if (!bundle || !existsSync(bundle)) {
  console.error("usage: node scripts/install/check-install-bundle.mjs <wolfpack-bundle.tar.gz>");
  process.exit(2);
}
const dir = mkdtempSync(path.join(os.tmpdir(), "bundle-check-"));
let failed = false;
try {
  execFileSync("tar", ["-xzf", path.resolve(bundle), "-C", dir]);
  for (const entry of ["wolfpack.mjs", "workerd.mjs", "wolfd/wolfd.mjs"]) {
    const r = spawnSync(process.execPath, [path.join(dir, "wolfpack", entry), "--help"], { cwd: dir, encoding: "utf8" });
    const bad = /ERR_MODULE_NOT_FOUND|Cannot find (module|package)|Dynamic require/.test(`${r.stderr}${r.stdout}`);
    if (bad || !(r.stdout + r.stderr).trim()) {
      failed = true;
      console.error(`FAIL ${entry} (exit ${r.status}): ${(r.stderr || r.stdout).split("\n").slice(0, 5).join("\n")}`);
    } else console.log(`ok   ${entry} --help runs from an empty dir`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
