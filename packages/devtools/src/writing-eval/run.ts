/**
 * CLI of the writing eval. It makes PAID model calls: run by hand only, never from a test or CI.
 *
 *   run.js run --cases a.json,b.json --out run.json --wolf <wolf.yaml> [--only name] [--limit n] [--runs 2] [--budget 8] [--system name=file] [--dry-run] [--resume]
 *   run.js check run.json
 *   run.js compare baseline.json new.json
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import { createAdapter } from "@wolfpack/engine";
import { loadPlugins } from "@wolfpack/engine/plugins";
import { outsideRepo } from "./paths.js";
import { compareRuns, reportRun } from "./report.js";
import { estimateUsd, plan, positive, runPlanned, worstUsd, type EvalCase, type Models, type RunFile } from "./runner.js";

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cases: { type: "string" },
    out: { type: "string" },
    wolf: { type: "string" },
    only: { type: "string" },
    limit: { type: "string" },
    runs: { type: "string" },
    budget: { type: "string", default: "8" },
    system: { type: "string", multiple: true },
    "dry-run": { type: "boolean" },
    resume: { type: "boolean" },
  },
});
const json = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;
const [command, ...files] = positionals;

if (command === "check") console.log(reportRun(json<RunFile>(files[0]!)));
else if (command === "compare") console.log(compareRuns(json<RunFile>(files[0]!), json<RunFile>(files[1]!)));
else if (command === "run" && v.cases && v.wolf && (v.out || v["dry-run"])) await run();
else throw new Error("usage: run --cases <files> --wolf <wolf.yaml> --out <file> [--dry-run|--resume] | check <run> | compare <base> <new>");

async function run(): Promise<void> {
  const wolf = parse(readFileSync(v.wolf!, "utf8")) as {
    plugins?: string[];
    models: Record<"main" | "smart" | "fast", { provider: string; model: string }>;
    tiers?: Partial<Record<"smart" | "fast", { thinking?: Models["smart"]["thinking"] }>>;
  };
  const m = wolf.models;
  const models: Models = {
    main: { model: m.main.model },
    smart: { model: m.smart.model, thinking: wolf.tiers?.smart?.thinking },
    fast: { model: m.fast.model, thinking: wolf.tiers?.fast?.thinking },
  };
  const systems = Object.fromEntries((v.system ?? []).map((s) => [s.split("=")[0]!, readFileSync(s.slice(s.indexOf("=") + 1), "utf8")]));
  const cases = v.cases!.split(",").flatMap((f) => json<EvalCase[]>(f));
  const budgetUsd = positive("--budget", v.budget!);
  const planned = plan(cases, {
    models,
    only: v.only,
    systems,
    ...(v.limit === undefined ? {} : { limit: positive("--limit", v.limit) }),
    ...(v.runs === undefined ? {} : { runs: positive("--runs", v.runs) }),
  });
  console.log(
    `${planned.length} calls, estimated $${estimateUsd(planned).toFixed(2)}, worst case $${worstUsd(planned).toFixed(2)}, limit $${budgetUsd.toFixed(2)}`,
  );
  if (v["dry-run"]) return;

  const out = outsideRepo(v.out!, dirname(v.wolf!));
  if (existsSync(out) && !v.resume) throw new Error(`${v.out} exists: pass --resume to finish it, or choose another file`);
  const previous = existsSync(out) ? json<RunFile>(out) : undefined;

  // The wolf's own provider route; the plug-in handles its own credentials (folder: WOLFPACK_PLUGINS_DIR or the pack's).
  await loadPlugins({ enabled: wolf.plugins ?? [] });
  const adapter = createAdapter({ provider: m.smart.provider, defaultModel: m.smart.model });
  const save = (file: RunFile) => {
    writeFileSync(`${out}.tmp`, JSON.stringify(file, null, 2));
    renameSync(`${out}.tmp`, out);
    const r = file.results.at(-1);
    if (r) console.log(`${file.results.length}/${planned.length} ${r.id}#${r.run} $${r.costUsd.toFixed(3)}${r.error ? ` ERROR ${r.error}` : ""}`);
  };
  const done = await runPlanned(adapter, planned, budgetUsd, save, previous);
  if (done.stoppedAtBudget) console.log("stopped at the spending limit");
  console.log(reportRun(done));
}
