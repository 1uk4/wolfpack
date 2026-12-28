#!/usr/bin/env node
/**
 * Proves an install bundle runs on its own (work-wolfpack-wUaTZft): extracts it into an empty temp dir (no node_modules, no repo above it)
 * and runs `--help` on the CLI, workerd and wolfd entries. A missing dependency or a bad bundle shows up as an import error / non-zero exit.
 * Then has the bundled wolfd resize a large image as its read tool would (work-wolfpack-TJwpHzb).
 * Also checks the shipped defaults (prompts/, agents/, standards/) and the memory extension a new wolf needs (work-wolfpack-ZGWxUy5),
 * and the licence texts (LICENSE, NOTICE, every file of licenses/).
 *   node scripts/install/check-install-bundle.mjs <wolfpack-bundle.tar.gz>
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkImageRead } from "./check-image-read.mjs";

const bundle = process.argv[2];
if (!bundle || !existsSync(bundle)) {
  console.error("usage: node scripts/install/check-install-bundle.mjs <wolfpack-bundle.tar.gz>");
  process.exit(2);
}
const dir = mkdtempSync(path.join(os.tmpdir(), "bundle-check-"));
let failed = false;
try {
  execFileSync("tar", ["-xzf", path.resolve(bundle), "-C", dir]);
  for (const entry of ["wolfpack.mjs", "workerd.mjs", "wolfd/wolfd.mjs", "hubd/hubd.mjs"]) {
    const r = spawnSync(process.execPath, [path.join(dir, "wolfpack", entry), "--help"], { cwd: dir, encoding: "utf8" });
    const bad = /ERR_MODULE_NOT_FOUND|Cannot find (module|package)|Dynamic require/.test(`${r.stderr}${r.stdout}`);
    if (bad || !(r.stdout + r.stderr).trim()) {
      failed = true;
      console.error(`FAIL ${entry} (exit ${r.status}): ${(r.stderr || r.stdout).split("\n").slice(0, 5).join("\n")}`);
    } else console.log(`ok   ${entry} --help runs from an empty dir`);
  }
  const top = path.join(dir, "wolfpack");
  try {
    console.log(`ok   wolfd reads a large image: ${checkImageRead(process.execPath, path.join(top, "wolfd", "wolfd.mjs"))}`);
  } catch (e) {
    failed = true;
    console.error(`FAIL wolfd cannot resize a large image: ${e.message}`);
  }
  for (const sub of ["prompts", "agents", "standards"]) {
    const p = path.join(top, sub);
    if (!existsSync(p) || !readdirSync(p).some((f) => f.endsWith(".md"))) {
      failed = true;
      console.error(`FAIL ${sub}/ missing or empty`);
    } else console.log(`ok   ${sub}/ shipped`);
  }
  try {
    const v = JSON.parse(readFileSync(path.join(top, "versions.json"), "utf8"));
    const ok =
      v.schema === 1 && v.version && ["cli", "workerd", "wolfd", "hubd", "console"].every((c) => typeof v.components?.[c] === "string" && v.components[c]);
    if (!ok || readFileSync(path.join(top, "VERSION"), "utf8").trim() !== v.version) throw new Error("fields missing or VERSION differs");
    console.log(`ok   versions.json ${v.version}`);
  } catch (e) {
    failed = true;
    console.error(`FAIL versions.json: ${e.message}`);
  }
  const licences = readdirSync(fileURLToPath(new URL("../../licenses", import.meta.url))).map((f) => `licenses/${f}`);
  for (const f of ["console/index.html", "hubd/hubd.mjs", "LICENSE", "NOTICE", ...licences]) {
    if (!existsSync(path.join(top, f))) {
      failed = true;
      console.error(`FAIL ${f} missing`);
    }
  }
  const native = execFileSync("find", [top, "-name", "*.node"], { encoding: "utf8" }).trim();
  if (native) {
    failed = true;
    console.error(`FAIL native addons in the bundle:\n${native}`);
  } else console.log("ok   pure JS (no .node files)");
  if (!existsSync(path.join(top, "extensions", "wolfpack-memory", "index.js"))) {
    failed = true;
    console.error("FAIL extensions/wolfpack-memory/index.js missing");
  } else console.log("ok   extensions/wolfpack-memory shipped");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
