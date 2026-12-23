#!/usr/bin/env node
// Affected-package detection for CI (and later `wolfpack run release`).
//   node scripts/affected.mjs <base> <head> [--github-output]    prints JSON on stdout
// Rules:
//  - changed files come from `git diff --name-only <base> <head>`; a missing/zero/unknown base marks EVERYTHING.
//  - root config (pnpm-lock.yaml, pnpm-workspace.yaml, root package.json, root tsconfig*.json, vitest/turbo config, .github/workflows/**) marks everything.
//  - a file under a workspace dir marks that workspace; docs (*.md, docs/**, LICENSE) mark nothing.
//  - affected packages = changed + everything that depends on them (dependencies/devDependencies/peer/optional, or the package.json `ci.affectedBy` list), transitively.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, appendFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const COMPONENTS = {
  wolfd: "@wolfpack/wolfd",
  workerd: "@wolfpack/workerd",
  hubd: "@wolfpack/hubd",
  console: "@wolfpack/console",
};
export const ROOT_CONFIG = [
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^package\.json$/,
  /^tsconfig[^/]*\.json$/,
  /^vitest\.(config|setup)\.[cm]?[jt]s$/,
  /^turbo\.json$/,
  /^\.github\/workflows\//,
  /^scripts\/affected\./,
];
// Markdown in packages/agents/{agents,standards,prompts} is agent profiles, standards and prompts: prompt input
// (golden-tested in wolfd), not docs. Same dirs as SHIPPED_ASSETS in packages/devtools/src/release.ts.
const DOC = [/^(?!packages\/agents\/(agents|standards|prompts)\/).*\.md$/i, /^docs\//, /^LICENSE/, /^ATTRIBUTION/];
const ZERO = /^0+$/;
/** Above this many changed files the diff is a bulk/merge push: treat it as "everything" rather than carry the list. */
export const MAX_CHANGED_FILES = 3000;

/** Workspace dirs whose `packages/<x>/dist` a workspace's source/tests import by relative path (not declared as a dependency). */
function distImports(root, dir) {
  const found = new Set();
  const walk = (d) => {
    for (const e of readdirSync(join(root, d), { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!["node_modules", ".next", "dist", ".turbo"].includes(e.name)) walk(`${d}/${e.name}`);
      } else if (/\.[cm]?[jt]sx?$/.test(e.name))
        for (const m of readFileSync(join(root, d, e.name), "utf8").matchAll(/packages\/([\w-]+)\/dist\b/g)) found.add(`packages/${m[1]}`);
    }
  };
  walk(dir);
  return [...found];
}

/** Package dirs the root scripts/*.mjs import from dist (e.g. dev-stack-extensions.mjs loads packages/cli/dist): the scripts suite needs them built. */
export function scriptsDistImports(root) {
  const found = new Set();
  for (const e of readdirSync(join(root, "scripts"), { withFileTypes: true }))
    if (e.isFile() && /\.[cm]?js$/.test(e.name))
      for (const m of readFileSync(join(root, "scripts", e.name), "utf8").matchAll(/packages\/([\w-]+)\/dist\b/g)) found.add(`packages/${m[1]}`);
  const ext = join(root, "packages/devtools/src/preview/dev-stack-extensions.mjs"); // moved out of scripts/; still loads packages from dist
  if (existsSync(ext)) for (const m of readFileSync(ext, "utf8").matchAll(/packages\/([\w-]+)\/dist\b/g)) found.add(`packages/${m[1]}`);
  return [...found].sort();
}

/** Workspaces: [{name, dir, deps:[workspace names], inTsRoot}] from the root package.json globs. */
const name_is_console = (n) => n === COMPONENTS.console;
export function loadWorkspaces(root) {
  const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const dirs = [];
  for (const g of rootPkg.workspaces ?? []) {
    if (!g.endsWith("/*")) {
      dirs.push(g);
      continue;
    }
    const base = g.slice(0, -2);
    if (!existsSync(join(root, base))) continue;
    for (const d of readdirSync(join(root, base), { withFileTypes: true }))
      if (d.isDirectory() && existsSync(join(root, base, d.name, "package.json"))) dirs.push(`${base}/${d.name}`);
  }
  const pkgs = dirs.map((dir) => ({ dir, pkg: JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) }));
  const names = new Set(pkgs.map((p) => p.pkg.name));
  const tsRoot = existsSync(join(root, "tsconfig.json"))
    ? (JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8")).references?.map((r) => r.path.replace(/^\.\//, "")) ?? [])
    : [];
  return pkgs.map(({ dir, pkg }) => ({
    name: pkg.name,
    dir,
    // declared deps, plus `ci.affectedBy`: workspaces this one reaches at runtime without importing them (spawns a built hubd, etc.)
    deps: [
      ...new Set([
        ...["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((k) => Object.keys(pkg[k] ?? {})),
        ...(pkg.ci?.affectedBy ?? []),
      ]),
    ].filter((d) => names.has(d)),
    inTsRoot: tsRoot.includes(dir),
    hasTest: !!pkg.scripts?.test,
    // only the console's tests load other packages' dist at runtime
    distImports: name_is_console(pkg.name) ? distImports(root, dir) : [],
  }));
}

/** Pure: changed files (or null = unknown) + workspaces -> result. */
export function computeAffected(changed, workspaces, scriptsDist = []) {
  const all = changed === null || changed.length > MAX_CHANGED_FILES || changed.some((f) => ROOT_CONFIG.some((r) => r.test(f)));
  const files = (changed ?? []).filter((f) => !DOC.some((r) => r.test(f)));
  const hit = new Set();
  if (all) workspaces.forEach((w) => hit.add(w.name));
  else for (const f of files) for (const w of workspaces) if (f === w.dir || f.startsWith(w.dir + "/")) hit.add(w.name);
  // transitive dependents
  for (let grew = true; grew;) {
    grew = false;
    for (const w of workspaces)
      if (!hit.has(w.name) && w.deps.some((d) => hit.has(d))) {
        hit.add(w.name);
        grew = true;
      }
  }
  const packages = workspaces
    .filter((w) => hit.has(w.name))
    .map((w) => w.name)
    .sort();
  const components = Object.entries(COMPONENTS)
    .filter(([, p]) => hit.has(p))
    .map(([c]) => c);
  const has = (re) => all || files.some((f) => re.test(f));
  const byName = new Map(workspaces.map((w) => [w.name, w]));
  const dirs = (f) =>
    packages
      .map((n) => byName.get(n))
      .filter(f)
      .map((w) => w.dir);
  // console tests import @wolfpack/* deps from dist, so build them too (tsc --build follows their references)
  const consoleTests = hit.has("@wolfpack/console");
  // ...plus packages imported from dist by relative path (e.g. packages/wolfd/dist/wolfd/testing/scripted-model.js), derived by scanning console sources
  const con = byName.get("@wolfpack/console");
  const consoleDeps =
    !all && consoleTests
      ? [...(con?.deps ?? []).map((n) => byName.get(n)?.dir), ...(con?.distImports ?? [])].filter((d) => workspaces.some((w) => w.dir === d && w.inTsRoot))
      : [];
  const scriptsTests = has(/^scripts\/[^/]*\.test\.ts$|^packages\/devtools\/src\/preview\/(runtime-update|dev-stack-extensions)\./);
  // the scripts suite loads these packages from dist, so build them too when it runs
  const scriptsDeps = !all && scriptsTests ? scriptsDist.filter((d) => workspaces.some((w) => w.dir === d && w.inTsRoot)) : [];
  const tsProjects = all ? ["."] : [...new Set([...dirs((w) => w.inTsRoot), ...consoleDeps, ...scriptsDeps])];
  const tracerPk = ["@wolfpack/hubd", "@wolfpack/workerd", "@wolfpack/wolfd"];
  return {
    all,
    changedFiles: changed ?? null,
    packages,
    components,
    /** `tsc --build` targets: affected packages that are root TS references (all => the root project); with console tests, also console's workspace deps. */
    tsProjects,
    /** vitest path filters for affected packages (all => whole suite). */
    vitestPaths: all ? [] : dirs((w) => w.inTsRoot).map((d) => `${d}/src`),
    /** root-level vitest suites outside packages/ */
    extensionsTests: has(/^packages\/[a-z]+-extension\//) || packages.includes("@wolfpack/wolfd") || packages.includes("@wolfpack/memory"),
    scriptsTests,
    consoleTests,
    /** PR-into-home-branch gate: the runtime packages, extensions and the tracer, whose breakage only the slow project or the stub tracer catches */
    runtime:
      [
        "@wolfpack/wolfd",
        "@wolfpack/hubd",
        "@wolfpack/workerd",
        "@wolfpack/kb-store",
        "@wolfpack/kb-curate",
        "@wolfpack/kb-core",
        "@wolfpack/kb-read",
        "@wolfpack/memory",
      ].some((p) => hit.has(p)) ||
      has(/^packages\/[a-z]+-extension\//) ||
      has(/^deploy\/proofs\/tracer\//),
    tracer: tracerPk.some((p) => hit.has(p)) || has(/^deploy\/proofs\/tracer\//),
    /** the app supervisor test runs real hubd/workerd/wolfd bundles (apps/desktop/electron); it needs the runtime build step */
    desktopTests: has(/^apps\/desktop\//) || tracerPk.some((p) => hit.has(p)) || hit.has("@wolfpack/memory") || hit.has("@wolfpack/protocol"),
    release:
      has(/^deploy\/proofs\/release\//) ||
      has(/^deploy\/release\//) ||
      packages.includes("@wolfpack/wolfd") ||
      has(/^scripts\/[^/]*release[^/]*$/) ||
      has(/^pnpm-lock\.yaml$/),
  };
}

/** The CI-facing result: everything but the changed-file list, so a huge diff cannot overflow a step output or env var. */
export function summarize(result) {
  const { changedFiles: list, ...rest } = result;
  return { ...rest, changedCount: list ? list.length : null };
}

export function changedFiles(base, head, cwd) {
  if (!base || ZERO.test(base) || !head) return null;
  try {
    return execFileSync("git", ["diff", "--name-only", "--no-renames", base, head], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\n")
      .filter(Boolean);
  } catch {
    return null; // base not in the clone (force-push, shallow): be safe, mark everything
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [base, head, flag] = process.argv.slice(2);
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const result = summarize(computeAffected(changedFiles(base, head, root), loadWorkspaces(root), scriptsDistImports(root)));
  console.log(JSON.stringify(result, null, 2));
  if (flag === "--github-output" && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `affected=${JSON.stringify(result)}\n`);
}
