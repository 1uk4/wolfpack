#!/usr/bin/env node
/**
 * Build the worker-machine install bundle (work-wolfpack-wUaTZft): one platform-agnostic tarball with the prebuilt JS the installer
 * (GET /v1/install on the hub) unpacks, so a fresh machine needs no git, pnpm or build.
 *   node scripts/install/build-install-bundle.mjs [--out DIR] [--version X]     (run after `pnpm build:packages`; default out: dist-release)
 * Writes <out>/wolfpack-bundle-<version>.tar.gz, a copy <out>/wolfpack-bundle.tar.gz (the fixed name the installer downloads) and a .sha256 beside each.
 * Layout (top dir `wolfpack/`): wolfpack.mjs (CLI), workerd.mjs, wolfd/wolfd.mjs, VERSION, bin/wolfpack (sh wrapper that finds node),
 * prompts/ agents/ standards/ (the shipped defaults wolfd resolves one level above wolfd/, work-wolfpack-ZGWxUy5) and
 * extensions/<dir>/index.js (the repo extensions prebuilt as `pack apply` builds them; workerd copies them into a new wolf's den).
 * Native modules: none are bundled. ws, onnxruntime and the like are optional and left external (ws falls back to plain JS).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { buildDurableExtension, skipReasons } from "../../packages/cli/dist/bundle.js";

/** The shipped defaults the bundled wolfd resolves beside its own dir (bundledPromptsDir, bundledAgentsDir, bundledStandardsDir). */
const BUNDLE_ASSET_DIRS = ["prompts", "agents", "standards"];
/** The repo extensions every bundle carries (registry keys, packages/cli/src/core/extensions.ts). */
const BUNDLE_EXTENSIONS = ["memory", "browser", "telegram"];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const out = path.resolve(arg("out") ?? path.join(root, "dist-release"));
const version = arg("version") ?? `0.0.0-dev+${execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim()}`;
const stage = mkdtempSync(path.join(os.tmpdir(), "wolfpack-bundle-"));
const top = path.join(stage, "wolfpack");
mkdirSync(path.join(top, "wolfd"), { recursive: true });
mkdirSync(path.join(top, "bin"), { recursive: true });

const common = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  external: ["bufferutil", "utf-8-validate", "onnxruntime-node", "@huggingface/tokenizers"],
  logLevel: "warning",
};
for (const [entry, file] of [
  ["packages/cli/src/bin/wolfpack.ts", "wolfpack.mjs"],
  ["packages/workerd/src/bin/workerd.ts", "workerd.mjs"],
  ["packages/wolfd/src/bin/wolfd.ts", "wolfd/wolfd.mjs"],
]) {
  await esbuild.build({ ...common, entryPoints: [path.join(root, entry)], outfile: path.join(top, file) });
}
for (const dir of BUNDLE_ASSET_DIRS) cpSync(path.join(root, "packages", "agents", dir), path.join(top, dir), { recursive: true });
for (const key of BUNDLE_EXTENSIONS) {
  if (!(await buildDurableExtension(key, path.join(top, "extensions")))) {
    // memory is what makes a wolf a wolf: no bundle without it. The others are optional (browser needs playwright-core).
    if (key === "memory") throw new Error(`extension ${key} did not build: ${skipReasons.get(key) ?? "unknown reason"}`);
    console.warn(`bundle: extension ${key} left out: ${skipReasons.get(key) ?? "unknown reason"}`);
  }
}
writeFileSync(path.join(top, "VERSION"), `${version}\n`);
// The wrapper runs the bundle with the node next to it (the installer puts the node it fetched in ../node/bin), else the node on PATH.
writeFileSync(
  path.join(top, "bin", "wolfpack"),
  `#!/bin/sh
here="$(cd "\${0%/*}/.." && pwd -P)"
if [ -x "$here/../node/bin/node" ]; then node="$here/../node/bin/node"; else node=node; fi
exec "$node" "$here/wolfpack.mjs" "$@"
`,
);
chmodSync(path.join(top, "bin", "wolfpack"), 0o755);

mkdirSync(out, { recursive: true });
const file = path.join(out, `wolfpack-bundle-${version.replace(/[^A-Za-z0-9._-]/g, "_")}.tar.gz`);
execFileSync("tar", ["-czf", file, "-C", stage, "wolfpack"]);
cpSync(file, path.join(out, "wolfpack-bundle.tar.gz"));
// <out>/wolfpack-bundle.tar.gz.sha256 ("<hex>  wolfpack-bundle.tar.gz"): the installer downloads it next to the bundle and refuses a mismatch.
const hex = createHash("sha256").update(readFileSync(file)).digest("hex");
writeFileSync(path.join(out, "wolfpack-bundle.tar.gz.sha256"), `${hex}  wolfpack-bundle.tar.gz\n`);
writeFileSync(`${file}.sha256`, `${hex}  ${path.basename(file)}\n`);
rmSync(stage, { recursive: true, force: true });
console.log(file);
