/**
 * CLI of the writing eval. It makes PAID model calls: run by hand only, never from a test or CI.
 *
 *   run.js run --cases a.json,b.json --out run.json --wolf <wolf.yaml> [--only name] [--limit n] [--budget 8] [--system name=file] [--dry-run]
 *   run.js check run.json
 *   run.js compare baseline.json new.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import { createAdapter } from "@wolfpack/engine";
import { loadPlugins } from "@wolfpack/engine/plugins";
import { compareRuns, reportRun } from "./report.js";
import { estimateUsd, plan, runPlanned, type EvalCase, type EvalResult, type Models } from "./runner.js";

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cases: { type: "string" },
    out: { type: "string" },
    wolf: { type: "string" },
    only: { type: "string" },
    limit: { type: "string" },
    budget: { type: "string", default: "8" },
    system: { type: "string", multiple: true },
    "dry-run": { type: "boolean" },
  },
});
const json = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;
const results = (file: string | undefined) => json<{ results: EvalResult[] }>(file!).results;
const [command, ...files] = positionals;

if (command === "check") console.log(reportRun(results(files[0])));
else if (command === "compare") console.log(compareRuns(results(files[0]), results(files[1])));
else if (command === "run" && v.cases && v.wolf && (v.out || v["dry-run"])) await run();
else throw new Error("usage: run --cases <files> --wolf <wolf.yaml> --out <file> [--dry-run] | check <run> | compare <base> <new>");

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
  const budgetUsd = Number(v.budget);
  const planned = plan(cases, { models, budgetUsd, only: v.only, limit: v.limit ? Number(v.limit) : undefined, systems });
  console.log(`${planned.length} calls, estimated $${estimateUsd(planned).toFixed(2)}, limit $${budgetUsd.toFixed(2)}`);
  if (v["dry-run"]) return;

  // The wolf's own provider route; the plug-in handles its own credentials (folder: WOLFPACK_PLUGINS_DIR or the pack's).
  await loadPlugins({ enabled: wolf.plugins ?? [] });
  const adapter = createAdapter({ provider: m.smart.provider, defaultModel: m.smart.model });
  const save = (all: EvalResult[]) => writeFileSync(v.out!, JSON.stringify({ at: new Date().toISOString(), results: all }, null, 2));
  const done = await runPlanned(adapter, planned, budgetUsd, (all) => {
    save(all);
    const r = all.at(-1)!;
    console.log(`${all.length}/${planned.length} ${r.id}#${r.run} $${r.costUsd.toFixed(3)}${r.error ? ` ERROR ${r.error}` : ""}`);
  });
  if (done.stoppedAtBudget) console.log("stopped at the spending limit");
  console.log(reportRun(done.results));
}
