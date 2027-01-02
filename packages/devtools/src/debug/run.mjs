import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import * as conditionFiles from "./conditions/index.mjs";
import { wholeNumber } from "./conditions/value.mjs";
import { ensureExport } from "./console-export.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const known = Object.values(conditionFiles);
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    words: { type: "string", default: "120" },
    "tokens-per-second": { type: "string", default: "40" },
    messages: { type: "string", default: "1" },
    recording: { type: "string", default: "on" },
    queued: { type: "string", default: "0" },
    wait: { type: "string", default: "8" },
    size: { type: "string" },
    save: { type: "string" },
    after: { type: "string", multiple: true },
    ...Object.fromEntries(known.map(({ option, type }) => [option, { type }])),
  },
});
const [action = "check", ...paths] = positionals;
if (!["check", "serve", "rules", "page"].includes(action)) throw new Error(`unknown action "${action}"`);
if (values.size && !["1x", "10x"].includes(values.size)) throw new Error(`unknown size "${values.size}": use 1x or 10x`);

const faults = known.filter(({ option }) => values[option] !== undefined).map((condition) => condition.make(values[condition.option]));
if (faults.length && action !== "check") throw new Error("a condition needs check: only there is it confirmed to have been applied");

const waitSeconds = wholeNumber("wait", values.wait, 1, 600);

if (action === "rules" || action === "page") {
  execFileSync(process.execPath, ["scripts/turbo.mjs", "run", "build", "--filter=@wolfpack/debug"], { cwd: ROOT, stdio: ["ignore", 2, 2] });
}
if (action === "page") {
  const { servePage } = await import("./page.mjs");
  console.log(`page: ${await servePage(paths)}/__debug/page (the same as text: /__debug/report)   Ctrl-C stops`);
  await new Promise(() => {});
}
if (action === "rules") {
  const { printVerdicts } = await import("./rules.mjs");
  printVerdicts(paths, values.after);
  process.exit(0);
}
if (values.save && values.recording === "off") throw new Error("--save needs recording");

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
const words = faults.find((f) => f.words)?.words;
const workload = ["words", "tokens-per-second", "messages", "queued"].filter((name) => name !== "words" || !words).map((name) => `${name}-${values[name]}`);
const waited = waitSeconds === 8 ? [] : [`wait-${waitSeconds}`];
const conditions = [...workload, ...waited, ...(values.save ? ["idle-windows", "unseen-emulated"] : [])];
const options = { build, tokensPerSecond: Number(values["tokens-per-second"]), recording, size: values.size, conditions, faults, settle: Boolean(values.save) };
const stack = await startDebugStack(options).catch((e) => {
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
      JSON.stringify(
        await check(stack, {
          words: words ?? Number(values.words),
          tokensPerSecond: Number(values["tokens-per-second"]),
          faults,
          waitMs: waitSeconds * 1000,
          messages: Number(values.messages),
          queued: Number(values.queued),
          recording,
          save: values.save && path.resolve(values.save),
        }),
      ),
    );
  } finally {
    await stop();
  }
