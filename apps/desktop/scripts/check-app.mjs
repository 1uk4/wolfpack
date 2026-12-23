#!/usr/bin/env node
/**
 * Post-build smoke for the packaged app (work-wolfpack-07v3AmE):
 *   node apps/desktop/scripts/check-app.mjs <path to Wolfpack Console.app> [--signed]
 *
 * 1. The natives and the embedding model are inside Contents/Resources/runtime.
 * 2. With the app's own binary as Node (ELECTRON_RUN_AS_NODE=1), every required external a runtime bundle
 *    imports (scripts/runtime-externals.mjs) resolves from that bundle's folder to a package inside
 *    Resources/runtime. Nothing is started. A missing package (the Agent SDK once was) fails here, not at first launch.
 *    Also: no bundle holds the subscription bridge's code or statically imports the Agent SDK.
 * 3. --signed: codesign --verify --deep --strict, spctl -a -vv, xcrun stapler validate.
 *    --sign-only (a signed build that is not notarized yet): codesign --verify --deep --strict; Developer ID Application authority; hardened runtime;
 *    the main binary's entitlements equal build/entitlements.mac.plist; every nested .app/.framework/.node/.dylib validly signed by the same team;
 *    spctl is run but its rejection ("Unnotarized Developer ID") is informational; no stapler.
 * Exit 0 = all pass.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { REQUIRED_EXTERNALS } from "./runtime-externals.mjs";
import { parseSignature, sameEntitlements } from "./sign-plan.mjs";

const app = path.resolve(process.argv[2] ?? "");
const signed = process.argv.includes("--signed");
const signOnly = process.argv.includes("--sign-only");
if (!process.argv[2] || !app.endsWith(".app") || !fs.existsSync(app)) {
  console.error("usage: check-app.mjs <path to .app> [--signed | --sign-only]");
  process.exit(2);
}
const runtime = path.join(app, "Contents", "Resources", "runtime");
const bin = path.join(app, "Contents", "MacOS", path.basename(app, ".app"));
const problems = [];
const ok = (msg) => console.log(`ok   ${msg}`);
const bad = (msg) => {
  problems.push(msg);
  console.error(`FAIL ${msg}`);
};

const mustExist = [
  "node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node",
  "node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.dylib",
  "node_modules/onnxruntime-common/package.json",
  "node_modules/@huggingface/tokenizers/package.json",
  "embed-model/model.onnx",
  "embed-model/tokenizer.json",
  "embed-model/tokenizer_config.json",
];
for (const rel of mustExist) {
  const p = path.join(runtime, rel);
  if (!fs.existsSync(p)) bad(`missing ${rel}`);
  else if (rel.endsWith("model.onnx") && fs.statSync(p).size < 1e8) bad(`${rel} is too small`);
  else ok(rel);
}

// Every runtime bundle: the .mjs/.js files outside node_modules, prompts and agents.
const bundles = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!["node_modules", "prompts", "standards", "agents", "embed-model"].includes(e.name)) walk(p);
    } else if (/\.(mjs|js)$/.test(e.name)) bundles.push(p);
  }
};
walk(runtime);
if (bundles.length < 4) bad(`expected hubd, workerd, wolfd and the memory extension under runtime, found ${bundles.length} bundles`);

const probe = `
const { findPackageJSON } = require("node:module");
const [bundle, spec, runtime] = process.argv.slice(1);
let pj;
try { pj = findPackageJSON(spec, bundle); } catch (e) { console.log("ERR " + e.message.split("\\n")[0]); process.exit(1); }
if (!pj || !require("node:fs").realpathSync(pj).startsWith(require("node:fs").realpathSync(runtime) + "/")) { console.log("ERR resolves outside runtime: " + pj); process.exit(1); }
console.log(pj);
`;
for (const bundle of bundles) {
  const text = fs.readFileSync(bundle, "utf8");
  const rel = path.relative(runtime, bundle);
  for (const spec of REQUIRED_EXTERNALS) {
    if (!new RegExp(`["']${spec.replace(/[/@-]/g, (c) => `\\${c}`)}["']`).test(text)) continue;
    const r = spawnSync(bin, ["-e", probe, bundle, spec, runtime], { encoding: "utf8", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
    if (r.status === 0) ok(`${rel} imports ${spec} -> ${path.relative(runtime, r.stdout.trim())}`);
    else bad(`${rel} imports ${spec}, which does not resolve inside Resources/runtime (${(r.stdout || r.stderr).trim()})`);
  }
}

// The app is API-key only: the subscription bridge and the Agent SDK must not be in the packaged runtime.
if (fs.existsSync(path.join(runtime, "node_modules/@anthropic-ai/claude-agent-sdk"))) bad("runtime ships the Claude Agent SDK (the app is API-key only)");
// Provider plug-ins are installed into the user's state (<state>/plugins), never shipped inside the app: no directory under
// Resources/runtime/plugins, and no package in node_modules whose package.json carries a `wolfpack` plug-in manifest.
const dirsIn = (d) => {
  try {
    return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return [];
  }
};
const hasManifest = (d) => {
  try {
    return !!JSON.parse(fs.readFileSync(path.join(d, "package.json"), "utf8")).wolfpack;
  } catch {
    return false;
  }
};
const shippedPlugins = dirsIn(path.join(runtime, "plugins")).map((e) => `plugins/${e.name}`);
for (const e of dirsIn(path.join(runtime, "node_modules"))) {
  const pkgs = e.name.startsWith("@") ? dirsIn(path.join(runtime, "node_modules", e.name)).map((s) => `${e.name}/${s.name}`) : [e.name];
  for (const p of pkgs) if (hasManifest(path.join(runtime, "node_modules", p))) shippedPlugins.push(`node_modules/${p}`);
}
if (shippedPlugins.length) bad(`runtime ships a plug-in package (${shippedPlugins.join(", ")}); plug-ins live in the user's state, not in the app`);
// BRIDGE_MARKER is a string literal from the bridge's own code (stateless/errors.ts); minifiers keep string literals, and the build stub never contains it.
const BRIDGE_MARKER = "Claude request failed (fatal, do not retry)";
const SDK_IMPORT = /(?:from|import)\s*["']@anthropic-ai\/claude-agent-sdk["']/;
for (const bundle of bundles) {
  const text = fs.readFileSync(bundle, "utf8");
  const rel = path.relative(runtime, bundle);
  if (text.includes(BRIDGE_MARKER)) bad(`${rel} contains the Claude subscription bridge (the app is API-key only)`);
  // A static import of the SDK makes the bundle die at start when the SDK is not shipped.
  if (SDK_IMPORT.test(text)) bad(`${rel} has a static import of @anthropic-ai/claude-agent-sdk, which the app does not ship`);
}

// The onnx native must load under the app's own binary: proves library validation and @loader_path work (signed mode).
{
  const node = path.join(runtime, "node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node");
  const r = spawnSync(
    bin,
    [
      "-e",
      "try { process.dlopen({ exports: {} }, process.argv[1]); console.log('loaded'); } catch (e) { console.log('ERR ' + e.message); process.exit(1); }",
      node,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    },
  );
  if (r.status === 0) ok("onnxruntime_binding.node loads (dlopen)");
  else bad(`onnxruntime_binding.node does not load: ${(r.stdout || r.stderr).trim().slice(0, 400)}`);
}

/** Signed modes: the dmg container next to the .app folder is signed too (skipped when the build left none). */
const distDir = path.dirname(app);
const dmgCheck = () => {
  const dmgs = fs.existsSync(path.join(distDir, "..")) ? fs.readdirSync(path.join(distDir, "..")).filter((f) => f.endsWith(".dmg")) : [];
  for (const d of dmgs) {
    const r = spawnSync("codesign", ["--verify", "--verbose=2", path.join(distDir, "..", d)], { encoding: "utf8" });
    if (r.status === 0) ok(`codesign dmg ${d}`);
    else bad(`codesign dmg ${d}: ${(r.stderr || r.stdout).trim().split("\n").pop()}`);
  }
};

if (signed) {
  dmgCheck();
  for (const [label, cmd, a] of [
    ["codesign", "codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]],
    ["spctl", "spctl", ["-a", "-vv", app]],
    ["stapler", "xcrun", ["stapler", "validate", app]],
  ]) {
    const r = spawnSync(cmd, a, { encoding: "utf8" });
    if (r.status === 0) ok(label);
    else bad(`${label}: ${(r.stderr || r.stdout).trim().split("\n").pop()}`);
  }
}

signOnly: if (signOnly) {
  dmgCheck();
  const sh = (cmd, a, input) => {
    const r = spawnSync(cmd, a, { encoding: "utf8", input });
    return { ...r, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };
  const v = sh("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  if (v.error) {
    bad(`codesign is not available (${v.error.code ?? v.error.message}): the --sign-only checks need macOS`);
    break signOnly;
  }
  if (v.status === 0) ok("codesign --verify --deep --strict");
  else bad(`codesign: ${(v.stderr || v.stdout).trim().split("\n").pop()}`);

  const sig = parseSignature(sh("codesign", ["-dvv", bin]).stderr);
  if (sig.developerId) ok("authority is Developer ID Application");
  else bad("signature authority is not Developer ID Application");
  if (sig.hardenedRuntime) ok("hardened runtime flag set (flags=0x10000(runtime))");
  else bad("hardened runtime flag is not set");
  if (!sig.team) bad("main binary has no TeamIdentifier");

  const toJson = (xml) => {
    const r = sh("plutil", ["-convert", "json", "-o", "-", "-"], xml);
    return r.status === 0 && r.stdout ? JSON.parse(r.stdout) : null;
  };
  const want = toJson(fs.readFileSync(path.resolve(import.meta.dirname, "..", "build", "entitlements.mac.plist"), "utf8"));
  const got = toJson(sh("codesign", ["-d", "--entitlements", "-", "--xml", bin]).stdout);
  if (!want) bad("could not read build/entitlements.mac.plist");
  else if (want && got && sameEntitlements(want, got)) ok("embedded entitlements match build/entitlements.mac.plist");
  else bad(`embedded entitlements differ from build/entitlements.mac.plist (embedded: ${JSON.stringify(got)}, expected: ${JSON.stringify(want)})`);

  // Nested code: bundles (helpers, frameworks) and loose natives, none of them symlinks.
  const nested = [];
  const find = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (/\.(app|framework)$/.test(e.name)) nested.push(p);
        find(p);
      } else if (/\.(node|dylib)$/.test(e.name)) nested.push(p);
    }
  };
  find(path.join(app, "Contents"));
  let nestedBad = 0;
  for (const p of nested) {
    const rel = path.relative(app, p);
    const nv = sh("codesign", ["--verify", "--strict", p]);
    const ns = parseSignature(sh("codesign", ["-dvv", p]).stderr);
    if (nv.status !== 0) bad(`${rel}: not validly signed (${(nv.stderr || nv.stdout).trim().split("\n").pop()})`);
    else if (sig.team && ns.team !== sig.team) bad(`${rel}: team ${ns.team ?? "none"} is not the app's team ${sig.team}`);
    else continue;
    nestedBad++;
  }
  if (!sig.team && nested.length) bad("nested team comparison skipped: the main binary has no TeamIdentifier");
  if (nested.length && !nestedBad && sig.team) ok(`${nested.length} nested helpers/natives validly signed by team ${sig.team}`);
  if (!nested.length) bad("found no nested helpers or natives to check");

  // Not notarized yet: Gatekeeper is expected to reject. Informational only.
  const sp = sh("spctl", ["--assess", "--type", "execute", "-vv", app]);
  console.log(
    `info spctl ${sp.status === 0 ? "accepts the app (already notarized?)" : `rejects the app as expected before notarization: ${(sp.stderr || sp.stdout).trim().split("\n")[0]}`}`,
  );
}

if (problems.length) {
  console.error(`check-app: ${problems.length} problem(s)`);
  process.exit(1);
}
console.log("check-app: all checks passed");
