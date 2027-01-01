#!/usr/bin/env node
/**
 * Build the worker-machine install bundle (work-wolfpack-wUaTZft): one platform-agnostic tarball with the prebuilt JS the installer
 * (GET /v1/install on the hub) unpacks, so a fresh machine needs no git, pnpm or build.
 *   node scripts/install/build-install-bundle.mjs [--out DIR] [--channel stable|main] [--version X] [--ref R]     (run after `pnpm build:packages`; default out: dist-release)
 * Writes <out>/wolfpack-bundle-<version>.tar.gz, a copy <out>/wolfpack-bundle.tar.gz (the fixed name the installer downloads) and a .sha256 beside each.
 * Layout (top dir `wolfpack/`): wolfpack.mjs (CLI), workerd.mjs, wolfd/wolfd.mjs (with photon_rs_bg.wasm beside it), hubd/hubd.mjs, console/ (static export for HUBD_STATIC_DIR),
 * workerd/updater-root-core.mjs + workerd/wolfd-unit.sh + wolfd/launch.sh (the root host's updater, wolfd command and wolfd launcher, deploy/update/bundle/),
 * versions.json (per-component versions, docs/design/one-update-path.md), VERSION (the bundle version, scheme in bundle-versions.mjs), bin/wolfpack (sh wrapper that finds node),
 * prompts/ agents/ standards/ (the shipped defaults wolfd resolves one level above wolfd/, work-wolfpack-ZGWxUy5) and
 * extensions/<dir>/index.js (the repo extensions prebuilt as `pack apply` builds them; workerd copies them into a new wolf's den) and
 * LICENSE, NOTICE, licenses/ (the licence texts) and helper/ (locked helper; <out>/wolfpack-helper-<version>.sums.sha256 is its checksum).
 * Native modules: none are bundled. ws, onnxruntime and the like are optional and left external (ws falls back to plain JS).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { copyImageWasm } from "./copy-image-wasm.mjs";
import { bundleFileName, defaultBundleVersion, engineVersionDefine, versionsFromCheckout } from "./bundle-versions.mjs";
import { buildHelper } from "./helper-bundle.mjs";
import { buildDurableExtension, skipReasons } from "../../packages/cli/dist/bundle.js";
import { AVAILABLE_EXTENSIONS } from "../../packages/cli/dist/core/extensions.js";
import { readPiDurableVersion } from "../../packages/engine/dist/turn/version.js";

/** The shipped defaults the bundled wolfd resolves beside its own dir (bundledPromptsDir, bundledAgentsDir, bundledStandardsDir). */
const BUNDLE_ASSET_DIRS = ["prompts", "agents", "standards"];
/** The repo extensions every bundle carries (registry keys, packages/cli/src/core/extensions.ts). */
const BUNDLE_EXTENSIONS = ["memory", "browser"];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const out = path.resolve(arg("out") ?? path.join(root, "dist-release"));
const channel = arg("channel") ?? "stable";
const version = arg("version") ?? defaultBundleVersion(root, channel);
const stage = mkdtempSync(path.join(os.tmpdir(), "wolfpack-bundle-"));
const top = path.join(stage, "wolfpack");
mkdirSync(path.join(top, "wolfd"), { recursive: true });
mkdirSync(path.join(top, "hubd"), { recursive: true });
mkdirSync(path.join(top, "bin"), { recursive: true });

// Resolved as the engine itself resolves it; throws (failing the build) when pi-durable is not installed.
const engineDefine = engineVersionDefine(readPiDurableVersion(path.join(root, "packages/engine/dist/turn/version.js")));
const common = {
  define: engineDefine,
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
  ["packages/hubd/src/cli/cli.ts", "hubd/hubd.mjs"],
]) {
  await esbuild.build({ ...common, entryPoints: [path.join(root, entry)], outfile: path.join(top, file) });
}
copyImageWasm(path.join(top, "wolfd"));
const helperSums = await buildHelper({ esbuild, common, root, top });
// What a root host needs beyond the entry points (deploy/update/setup.sh, units/): the root updater core, workerd's wolfd command and wolfd's launcher.
mkdirSync(path.join(top, "workerd"), { recursive: true });
await esbuild.build({
  ...common,
  entryPoints: [path.join(root, "packages/workerd/src/services/updater/root-oneshot.ts")],
  outfile: path.join(top, "workerd/updater-root-core.mjs"),
});
cpSync(path.join(root, "deploy/update/bundle/wolfd-unit.sh"), path.join(top, "workerd/wolfd-unit.sh"));
cpSync(path.join(root, "deploy/update/bundle/launch.sh"), path.join(top, "wolfd/launch.sh"));
chmodSync(path.join(top, "workerd/wolfd-unit.sh"), 0o755);
chmodSync(path.join(top, "wolfd/launch.sh"), 0o755);
for (const dir of BUNDLE_ASSET_DIRS) cpSync(path.join(root, "packages", "agents", dir), path.join(top, dir), { recursive: true });
for (const f of ["LICENSE", "NOTICE", "licenses"]) cpSync(path.join(root, f), path.join(top, f), { recursive: true });
const builtKeys = [];
for (const key of BUNDLE_EXTENSIONS) {
  if (await buildDurableExtension(key, path.join(top, "extensions"))) builtKeys.push(key);
  else {
    // memory is what makes a wolf a wolf: no bundle without it. The others are optional (browser needs playwright-core).
    if (key === "memory") throw new Error(`extension ${key} did not build: ${skipReasons.get(key) ?? "unknown reason"}`);
    console.warn(`bundle: extension ${key} left out: ${skipReasons.get(key) ?? "unknown reason"}`);
  }
}
// extensions/KEYS ("key dir" lines, only the extensions built) and extensions/STAMP ("<version> <hash of the built bytes>"): wolfd/launch.sh refreshes
// a wolf's den/extensions from them when the hash differs (same contract as the old wolfd release, deploy/release/Dockerfile).
const extTop = path.join(top, "extensions");
mkdirSync(extTop, { recursive: true });
const keyLines = builtKeys.map((k) => {
  const ext = AVAILABLE_EXTENSIONS.find((e) => e.key === k);
  if (!ext) throw new Error(`bundle: BUNDLE_EXTENSIONS key "${k}" has no AVAILABLE_EXTENSIONS entry`);
  return `${k} ${ext.dir}`;
});
writeFileSync(path.join(extTop, "KEYS"), `${keyLines.join("\n")}\n`);
const extFiles = (d, rel = "") =>
  readdirSync(path.join(d, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? extFiles(d, path.join(rel, e.name)) : [path.join(rel, e.name)]));
const extHash = createHash("sha256");
for (const f of extFiles(extTop)
  .filter((f) => f !== "KEYS")
  .sort())
  extHash.update(`${f}\0`).update(readFileSync(path.join(extTop, f)));
writeFileSync(path.join(extTop, "STAMP"), `${version} ${extHash.digest("hex").slice(0, 16)}\n`);
// The console static export hubd serves from the bundle (HUBD_STATIC_DIR=<root>/console).
execFileSync("pnpm", ["--filter", "@wolfpack/console", "build:static"], { cwd: root, stdio: "inherit" });
const consoleOut = path.join(root, "apps/console/static-shell/out");
if (!existsSync(path.join(consoleOut, "index.html"))) throw new Error("console static export has no index.html");
cpSync(consoleOut, path.join(top, "console"), { recursive: true });
const versions = versionsFromCheckout(root, { channel, version, ref: arg("ref") });
writeFileSync(path.join(top, "versions.json"), `${JSON.stringify(versions, null, 2)}\n`);
writeFileSync(path.join(top, "VERSION"), `${version}\n`);
// The wrapper runs the bundle with the node next to it (the installer puts the node it fetched in $base/node/bin), else the node on PATH.
writeFileSync(
  path.join(top, "bin", "wolfpack"),
  `#!/bin/sh
here="$(cd "\${0%/*}/.." && pwd -P)"
# pwd -P resolves the active-version link, so the install dir is two up ($base/versions/<v>/); a plain install (no versions/) is one up.
if [ -x "$here/../../node/bin/node" ]; then node="$here/../../node/bin/node"; elif [ -x "$here/../node/bin/node" ]; then node="$here/../node/bin/node"; else node=node; fi
exec "$node" "$here/wolfpack.mjs" "$@"
`,
);
chmodSync(path.join(top, "bin", "wolfpack"), 0o755);

mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, `wolfpack-helper-${version}.sums.sha256`), `${helperSums}\n`);
const file = path.join(out, bundleFileName(version));
execFileSync("tar", ["-czf", file, "-C", stage, "wolfpack"]);
cpSync(file, path.join(out, "wolfpack-bundle.tar.gz"));
// <out>/wolfpack-bundle.tar.gz.sha256 ("<hex>  wolfpack-bundle.tar.gz"): the installer downloads it next to the bundle and refuses a mismatch.
const hex = createHash("sha256").update(readFileSync(file)).digest("hex");
writeFileSync(path.join(out, "wolfpack-bundle.tar.gz.sha256"), `${hex}  wolfpack-bundle.tar.gz\n`);
writeFileSync(`${file}.sha256`, `${hex}  ${path.basename(file)}\n`);
rmSync(stage, { recursive: true, force: true });
console.log(file);
