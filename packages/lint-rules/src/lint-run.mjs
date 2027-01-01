// The repo's files, and one run of its lint script in canary mode, shared by the coverage check and the counted limits.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { CANARY } from "./canary.mjs";

export const SOURCE = /\.[cm]?[jt]sx?$/;

/** Files that exist on disk: tracked ones, and with `others` also new ones that git does not ignore. */
export function repoFiles(root, others = true) {
  return execFileSync("git", ["ls-files", "-z", "--cached", ...(others ? ["--others", "--exclude-standard"] : [])], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 26,
  })
    .split("\0")
    .filter((f) => f && existsSync(join(root, f)));
}

/** Runs the root lint script itself in canary mode: its diagnostics, with repo paths, or why there are none. */
export function lintCanary(root) {
  const { lint } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts ?? {};
  if (!lint) return { error: "package.json: no lint script" };
  const path = `${join(root, "node_modules/.bin")}${delimiter}${process.env.PATH}`;
  const run = spawnSync(`${lint} -f json`, {
    cwd: root,
    shell: true,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    env: { ...process.env, PATH: path, [CANARY]: "1" },
  });
  try {
    const { diagnostics } = JSON.parse(run.stdout);
    return { diagnostics: diagnostics.map((d) => ({ ...d, filename: d.filename.replaceAll("\\", "/").replace(/^\.\//, "") })) };
  } catch {
    return { error: `coverage: "${lint} -f json" gave no JSON result: ${(run.stderr || run.stdout).slice(0, 500)}` };
  }
}
