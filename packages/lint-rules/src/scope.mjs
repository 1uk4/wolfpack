// Which files a rule applies to, and which repo path an import leads to. Shared by the rules and check:rules.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { glob } from "./glob.mjs";

/**
 * A predicate on repo paths for a rule's or table entry's `files` (default: all), `except` and `allow`.
 * @param {{ files?: string[], except?: string[], allow?: { path: string, module?: string, reason: string }[] }} scope
 */
export function inScope({ files = ["**"], except = [], allow = [] }) {
  const applies = files.map(glob);
  const skips = [...except, ...allow.filter((a) => !a.module).map((a) => a.path)].map(glob);
  return (file) => applies.some((m) => m(file)) && !skips.some((m) => m(file));
}

const roots = new Map();
/** The workspace root above a directory (examples run in a temporary one, so this is not tied to where the plugin lives). */
function rootOf(dir) {
  if (!roots.has(dir)) {
    const up = dirname(dir);
    roots.set(dir, existsSync(join(dir, "pnpm-workspace.yaml")) || up === dir ? dir : rootOf(up));
  }
  return roots.get(dir);
}

let lastFile;
let lastPath;
/** The repo path, with "/", of a file Oxlint is linting (`context.filename`). Kept for the next rule: resolving is slow. */
export function repoPathOf(filename) {
  if (filename !== lastFile) {
    lastPath = relative(rootOf(dirname(filename)), resolve(filename))
      .split(sep)
      .join("/");
    lastFile = filename;
  }
  return lastPath;
}

/** tsconfig `paths` aliases: files below `under` that write `prefix` mean `to`. */
const ALIASES = [{ under: "apps/console/", prefix: "@/", to: "apps/console/" }];

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const workspaces = new Map();
/** Package name → folder and `exports`, for every workspace package. */
function packagesOf(repo) {
  if (!workspaces.has(repo)) {
    const found = new Map();
    for (const group of ["packages", "packages/plugins", "apps"]) {
      if (!existsSync(join(repo, group))) continue;
      for (const name of readdirSync(join(repo, group))) {
        const manifest = join(repo, group, name, "package.json");
        if (!existsSync(manifest)) continue;
        const json = JSON.parse(readFileSync(manifest, "utf8"));
        found.set(json.name, { dir: `${group}/${name}`, exports: json.exports });
      }
    }
    workspaces.set(repo, found);
  }
  return workspaces.get(repo);
}

/** The source file or folder a package subpath ("." or "./x") names: its export, with dist/ read as src/. */
function sourceOf({ dir, exports }, subpath) {
  const map = typeof exports === "string" ? { ".": exports } : (exports ?? {});
  let value = map[subpath];
  for (const [key, pattern] of Object.entries(map)) {
    const [head, tail] = key.split("*");
    if (value || tail === undefined || !subpath.startsWith(head) || !subpath.endsWith(tail)) continue;
    const star = subpath.slice(head.length, subpath.length - tail.length);
    // Escaped: a specifier may hold a quote.
    value = JSON.parse(JSON.stringify(pattern).replaceAll("*", () => JSON.stringify(star).slice(1, -1)));
  }
  while (value && typeof value === "object") value = value.default ?? value.import ?? Object.values(value)[0];
  return posix.join(dir, value ? value.replace(/^(\.\/)?dist\//, "src/") : subpath);
}

/**
 * The repo path an import in `file` leads to: relative, tsconfig alias or workspace package.
 * Undefined for anything outside the repo. Packages are this repo's, also for an example in a temporary workspace.
 */
export function targetOf(spec, file, repo = REPO) {
  if (spec.startsWith(".")) return posix.join(posix.dirname(file), spec);
  const alias = ALIASES.find((a) => file.startsWith(a.under) && spec.startsWith(a.prefix));
  if (alias) return posix.join(alias.to, spec.slice(alias.prefix.length));
  const [scope, name, ...rest] = spec.split("/");
  const found = packagesOf(repo).get(spec.startsWith("@") ? `${scope}/${name}` : scope);
  return found && sourceOf(found, [".", ...(spec.startsWith("@") ? rest : [name, ...rest].filter(Boolean))].join("/"));
}
