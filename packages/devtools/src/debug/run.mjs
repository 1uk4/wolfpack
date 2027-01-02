import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { ensureExport } from "./console-export.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    words: { type: "string", default: "120" },
    "tokens-per-second": { type: "string", default: "40" },
    messages: { type: "string", default: "1" },
    recording: { type: "string", default: "on" },
    queued: { type: "string", default: "0" },
    size: { type: "string" },
  },
});
const [action = "check"] = positionals;
if (!["check", "serve"].includes(action)) throw new Error(`unknown action "${action}"`);
if (values.size && !["1x", "10x"].includes(values.size)) throw new Error(`unknown size "${values.size}": use 1x or 10x`);

const needed = ["client", "debug", "devtools", "engine", "gateway", "hubd", "usage", "wolfd", "workerd"].map((name) => `--filter=@wolfpack/${name}`);
execFileSync(process.execPath, ["scripts/turbo.mjs", "run", "build", ...needed], { cwd: ROOT, stdio: "inherit" });
const recording = values.recording !== "off";
const build = await ensureExport({ root: ROOT, recording });
console.log(`console export: commit ${build.commit}${build.dirty ? " (dirty)" : ""}, ${build.reused ? "reused" : "built now"}`);

if (values.size) process.env.TMPDIR ??= "/var/tmp";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "debug-home-"));
for (const name of Object.keys(process.env)) if (!["PATH", "LANG", "TMPDIR", "CHROME_PATH"].includes(name)) delete process.env[name];
process.env.HOME = home;

const { startDebugStack } = await import("./stack.mjs");
const stack = await startDebugStack({ build, tokensPerSecond: Number(values["tokens-per-second"]), recording, size: values.size }).catch((e) => {
  fs.rmSync(home, { recursive: true, force: true });
  throw e;
});
if (stack.data) console.log(`made-up data ${values.size} (sizes taken from one pack): ${JSON.stringify(stack.data)}`);
let stopping;
const stop = () => (stopping ??= stack.stop().finally(() => fs.rmSync(home, { recursive: true, force: true })));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => void stop().then(() => process.exit(0)));

if (action === "serve") console.log(`console: ${stack.console}\nsign in: ${stack.pairUrl}\nchat line: !say <words> <tag>   Ctrl-C stops`);
else
  try {
    const { check } = await import("./check.mjs");
    console.log(
      JSON.stringify(await check(stack, { words: Number(values.words), messages: Number(values.messages), queued: Number(values.queued), recording })),
    );
  } finally {
    await stop();
  }
