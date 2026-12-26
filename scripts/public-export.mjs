// Which tracked files survive the public export: `git ls-files` minus the globs in public-export.exclude.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Non-comment, non-empty lines of the exclude list. */
export function parseExcludeList(text) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      if (l.startsWith("!")) throw new Error(`public-export.exclude: negation is not supported: ${l}`);
      return l;
    });
}

function patternToRegExp(pattern) {
  const dir = pattern.endsWith("/");
  const body = pattern.replace(/^\//, "").replace(/\/$/, "");
  // Like gitignore: a pattern with no slash (other than a trailing one) matches at any depth.
  const anywhere = !pattern.replace(/\/$/, "").includes("/");
  const src = body
    .split("**")
    .map((part) =>
      part
        .split("*")
        .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join("[^/]*"),
    )
    .join(".*");
  return new RegExp(`^${anywhere ? "(.*/)?" : ""}${src}${dir ? "/.*" : "(/.*)?"}$`);
}

/** True when `file` (repo-relative, forward slashes) is excluded by one of `patterns`. */
export function isExcluded(file, patterns) {
  return patterns.some((p) => patternToRegExp(p).test(file));
}

/** Tracked files of the repo at `root` that survive the export. */
export function publicExportFiles(root, patterns = parseExcludeList(readFileSync(join(root, "public-export.exclude"), "utf8"))) {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.split("\0").filter((f) => f && !isExcluded(f, patterns));
}
