#!/usr/bin/env node
// Forwarding shim. REMOVE after the next stable release (once every installed runtime has updated past the move of this script).
// An installed runtime still on the old layout (the Mac auto-update-mac.mjs it is running, a launchd job, a hand-typed command)
// calls scripts/runtime-preview.mjs by path after pulling new code. The script now lives at packages/devtools/src/preview/runtime-preview.mjs.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const target = fileURLToPath(new URL("../packages/devtools/src/preview/runtime-preview.mjs", import.meta.url));
const r = spawnSync(process.execPath, [target, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
