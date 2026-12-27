/**
 * Bundle version and versions.json (work-wolfpack-WSlke7K, docs/design/one-update-path.md "Contract").
 * Bundle version: `<X.Y of releaseVersion>.<C>` on stable, `<X.Y>.<C>-main.1` on main, C = FULL commit count (git rev-list --count HEAD, so stable merges and main builds share one counter) of the
 * released commit. It grows with every release commit, and (compareVersions) a stable build outranks a main build of the same C.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { resolveVersion } from "../release-version.mjs";

const BUNDLE_COMPONENTS = ["cli", "workerd", "wolfd", "hubd", "console"];

export function bundleVersion({ releaseVersion, commitCount, channel }) {
  const m = /^(\d+)\.(\d+)\.\d+$/.exec(releaseVersion);
  if (!m) throw new Error(`releaseVersion "${releaseVersion}" is not X.Y.Z`);
  if (channel !== "stable" && channel !== "main") throw new Error(`channel must be stable or main, got "${channel}"`);
  if (!Number.isInteger(commitCount) || commitCount < 1) throw new Error("commitCount must be a positive integer");
  return `${m[1]}.${m[2]}.${commitCount}${channel === "main" ? "-main.1" : ""}`;
}

/** `resolved` = component -> version from tags (or null), `pkg` = component -> package.json version fallback. */
export function buildVersionsJson({ channel, version, ref, sha, builtAt, resolved, pkg }) {
  const components = {};
  for (const c of BUNDLE_COMPONENTS) {
    const v = resolved[c] ?? pkg[c];
    if (!v) throw new Error(`no version for component ${c}`);
    components[c] = v;
  }
  return { schema: 1, channel, version, ref, sha, builtAt, components };
}

/** esbuild `define` that stamps the pi-durable version into the bundle (packages/engine/src/turn/version.ts): the bundle carries no package to read it from. */
export function engineVersionDefine(piDurableVersion) {
  if (!/^\d+\.\d+\.\d+/.test(piDurableVersion)) throw new Error(`cannot read the pi-durable version to stamp into the bundle (got "${piDurableVersion}")`);
  return { __WOLFPACK_PI_DURABLE_VERSION__: JSON.stringify(piDurableVersion) };
}

const pkgPaths = { cli: "packages/cli", workerd: "packages/workerd", wolfd: "packages/wolfd", hubd: "packages/hubd", console: "apps/console" };

/** Reads tags and package.json from a checkout. */
export function versionsFromCheckout(root, { channel, version, ref }) {
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
  const resolved = {};
  const pkg = {};
  for (const c of BUNDLE_COMPONENTS) {
    if (c !== "cli") resolved[c] = resolveVersion(c, root);
    pkg[c] = JSON.parse(readFileSync(path.join(root, pkgPaths[c], "package.json"), "utf8")).version;
  }
  return buildVersionsJson({
    channel,
    version,
    ref: ref ?? git("rev-parse", "--abbrev-ref", "HEAD"),
    sha: git("rev-parse", "HEAD"),
    builtAt: new Date().toISOString(),
    resolved,
    pkg,
  });
}

export function defaultBundleVersion(root, channel) {
  // The version uses the FULL commit count: a shallow clone would give a smaller number and a version that goes backwards.
  const shallow = execFileSync("git", ["rev-parse", "--is-shallow-repository"], { cwd: root, encoding: "utf8" }).trim();
  if (shallow === "true") throw new Error("repository is shallow: the bundle version needs the full commit count (checkout with fetch-depth: 0)");
  const catalog = JSON.parse(readFileSync(path.join(root, "scripts/release-components.json"), "utf8"));
  const commitCount = Number(execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: root, encoding: "utf8" }).trim());
  return bundleVersion({ releaseVersion: catalog.releaseVersion, commitCount, channel });
}

export { bundleFileName } from "./bundle-file-name.mjs";
