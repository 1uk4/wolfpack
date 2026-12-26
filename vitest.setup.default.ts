// Default project guard: tests here may not start processes (docs/testing.md).
// Exception: read-only git through the sync forms (execFileSync/spawnSync), so repo walks can use `git ls-files`.
import cp from "node:child_process";
import module from "node:module";
import wt from "node:worker_threads";

const msg =
  "default-project tests may not start processes (read-only git via execFileSync/spawnSync is allowed); rename this file to *.integration.test.ts (docs/testing.md)";
const deny = () => {
  throw new Error(msg);
};
const READ_ONLY_GIT = new Set(["ls-files", "rev-parse", "status", "log", "show", "diff"]);
// First non-option argument must be an allowed subcommand; -C, --git-dir, --work-tree, -c and --exec-path before it are refused.
const readOnlyGit = (file: unknown, args: unknown): boolean => {
  if (file !== "git" || !Array.isArray(args)) return false;
  // `diff`/`log`/`show --output=<file>` would write a file.
  if (args.some((a) => typeof a === "string" && a.startsWith("--output"))) return false;
  for (const a of args) {
    if (typeof a !== "string") return false;
    if (!a.startsWith("-")) return READ_ONLY_GIT.has(a);
    if (a === "-C" || a === "-c" || a.startsWith("--git-dir") || a.startsWith("--work-tree") || a.startsWith("--exec-path")) return false;
  }
  return false;
};
const c = cp as unknown as Record<string, unknown>;
const realSync = { execFileSync: cp.execFileSync, spawnSync: cp.spawnSync } as unknown as Record<string, (...a: unknown[]) => unknown>;
for (const k of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) c[k] = deny;
for (const k of ["execFileSync", "spawnSync"] as const) {
  const real = realSync[k].bind(cp);
  c[k] = (...a: unknown[]) => {
    if (readOnlyGit(a[0], a[1])) return real(...a);
    return deny();
  };
}
(wt as unknown as Record<string, unknown>).Worker = class {
  constructor() {
    throw new Error(msg);
  }
};
module.syncBuiltinESMExports();
