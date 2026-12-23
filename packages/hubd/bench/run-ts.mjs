// Bench helper: bundle a bench .ts with esbuild (workspace packages stay external) and run it. Usage: node bench/run-ts.mjs bench/x.ts [args]
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
const [file, ...args] = process.argv.slice(2);
const out = resolve(`bench/.tmp-${process.pid}.mjs`);
await build({ entryPoints: [resolve(file)], outfile: out, bundle: true, platform: "node", format: "esm", packages: "external", logLevel: "error" });
const r = spawnSync(process.execPath, [out, ...args], { stdio: "inherit" });
rmSync(out, { force: true });
process.exit(r.status ?? 1);
