// Default project guard: tests here may not start processes (docs/testing.md).
import cp from "node:child_process";
import module from "node:module";
import wt from "node:worker_threads";

const msg = "default-project tests may not start processes; rename this file to *.integration.test.ts (docs/testing.md)";
const deny = () => {
  throw new Error(msg);
};
const c = cp as unknown as Record<string, unknown>;
for (const k of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) c[k] = deny;
(wt as unknown as Record<string, unknown>).Worker = class {
  constructor() {
    throw new Error(msg);
  }
};
module.syncBuiltinESMExports();
