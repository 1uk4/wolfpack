/**
 * ci flake prove <id> [--delay <file>] [--before '<exact line>'] [--timeout-evidence '<one line>'] [--json] [--log <file>]
 * Proves a fix: it breaks none of the rules, and passes N times in a row under the condition that reproduced the flake.
 * N comes from the measured failure rate. Success writes <run dir>/proof.json; anything else leaves none.
 */
import { rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../../errors.js";
import { EXIT } from "../exit.js";
import { claimRun, type DelayPlan, planDelay, restoreDelay } from "./delay.js";
import { interrupted, measure, type ModeResult } from "./modes.js";
import { type Proof, writeProof } from "./proof.js";
import { ciTimedOut, delayed, type Mode, readRepros, type Repro, type ReproPort } from "./repro.js";
import { checkRules } from "./rules.js";
import { packageRebuild, setUpRun } from "./start.js";
import { contentHash, listRuns, runDir, type RunState, withLock } from "./state.js";

const USAGE = "Usage: ci flake prove <id> [--delay <file>] [--before '<exact line>'] [--timeout-evidence '<one line>'] [--json] [--log <file>]";

export interface ProvePort extends ReproPort {
  /** Bounds of the passes required (50, 300). */
  passes?: { min: number; max: number };
}

const PASSES = { min: 50, max: 300 };
/** The chance that the unfixed test passes all N times. */
const DOUBT = 0.05;
const RUN_LIMIT_MS = 120_000;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const fail = (code: keyof typeof EXIT, message: string): CliError => new CliError(code, message, { exitCode: EXIT[code] });

function options(argv: string[], port: ProvePort) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        delay: { type: "string" },
        before: { type: "string" },
        "timeout-evidence": { type: "string" },
        json: { type: "boolean", default: false },
        log: { type: "string", default: join(port.home, "log.jsonl") },
      },
    });
  } catch {
    throw fail("usage", USAGE);
  }
  const [id = "", ...more] = parsed.positionals;
  const { delay: file, before, json, log } = parsed.values;
  const evidence = parsed.values["timeout-evidence"]?.trim();
  if (more.length || !/^[0-9a-f]{12}$/.test(id) || (file !== undefined && before === undefined) || evidence?.includes("\n")) throw fail("usage", USAGE);
  return { id, file, before, evidence, json, log };
}

type Options = ReturnType<typeof options>;

interface Condition {
  repro: Repro;
  mode: Mode;
  result: ModeResult;
  rate: number;
}

/** The recorded repro and mode that failed most often on the base, here; the faster one on a tie. */
function pickCondition(repros: Repro[], baseSha: string, cpus: number): Condition | undefined {
  const candidates = repros
    .filter((r) => r.baseSha === baseSha && r.platform === process.platform && r.cpus === cpus)
    .flatMap((repro) =>
      (Object.entries(repro.modes) as [Mode, ModeResult][])
        .filter(([mode, result]) => result.failures >= 2 && (mode !== "delay" || repro.delay))
        .map(([mode, result]) => ({ repro, mode, result, rate: result.failures / (result.runs - result.errors - result.ignoredTimeouts) })),
    );
  return candidates.sort((a, b) => b.rate - a.rate || a.result.medianMs - b.result.medianMs)[0];
}

const passesNeeded = (rate: number, { min, max }: { min: number; max: number }): number =>
  rate >= 1 ? min : Math.min(max, Math.max(min, Math.ceil(Math.log(DOUBT) / Math.log(1 - rate))));

/** The recorded delay, or the place --before names when the fix changed the recorded line. */
function replayDelay(worktree: string, chosen: Condition, opts: Options): { plan?: DelayPlan; condition: Proof["condition"] } {
  const { mode, result, repro } = chosen;
  const override = opts.before !== undefined;
  if (mode !== "delay" || !repro.delay) {
    if (override) throw fail("usage", `--delay and --before only move a recorded delay; the failure is replayed in ${mode} mode`);
    return { condition: { mode, load: result.load } };
  }
  const recorded = repro.delay;
  let plan: DelayPlan | undefined;
  let why = "";
  try {
    plan = planDelay(worktree, recorded);
  } catch (err) {
    why = (err as Error).message;
  }
  if (plan) {
    if (override) throw fail("usage", `the recorded delay still fits ${recorded.file}: leave out --delay and --before`);
    return { plan, condition: { mode, delay: recorded } };
  }
  if (opts.before === undefined)
    throw fail("weakProof", `the recorded delay no longer fits (${why}): name the line it now goes before with --before (and --delay if the file moved)`);
  const delay = { file: opts.file ?? recorded.file, before: opts.before, ms: recorded.ms };
  return { plan: planDelay(worktree, delay), condition: { mode, delay, delayMoved: { file: recorded.file, before: recorded.before } } };
}

async function prove(port: ProvePort, run: RunState, opts: Options, signal: AbortSignal): Promise<void> {
  const dir = runDir(port.home, run.id);
  const tree = contentHash(port.git, run.worktree);
  if (tree === port.git(["-C", run.worktree, "rev-parse", `${run.baseSha}^{tree}`]).trim())
    throw fail("usage", `no fix to prove: ${run.worktree} is as ${run.baseSha}`);
  const cpus = port.cpus ?? availableParallelism();
  const repros = readRepros(dir);
  const chosen = pickCondition(repros, run.baseSha, cpus);
  if (!chosen) throw fail("notReproduced", `no recorded failure to prove against (2 on this base and machine): run ci flake repro ${run.id}`);
  const { plan, condition } = replayDelay(run.worktree, chosen, opts);

  const timedOut =
    !!opts.evidence &&
    (ciTimedOut(port, opts.log, run) ||
      repros.some((r) => r.baseSha === run.baseSha && Object.values(r.modes).some((m) => m.errorLines.some((l) => /timed out/i.test(l)))));
  const rules = checkRules(port.git, run.worktree, run.baseSha, tree, { text: opts.evidence, timedOut });
  if (rules.violations.length) throw fail("weakProof", `the fix weakens the checks:\n${rules.violations.join("\n")}`);

  const required = passesNeeded(chosen.rate, port.passes ?? PASSES);
  await setUpRun(port, run);
  const deadline = Date.parse(run.deadline);
  // The fastest run: the median of a mode that times out is inflated.
  if (required * Math.min(...chosen.result.durationsMs) > deadline - port.now().getTime())
    throw fail("weakProof", `${required} passes do not fit before the deadline ${run.deadline}`);

  let after: ModeResult | undefined;
  const finished = await measure({
    target: { worktree: run.worktree, file: run.file, name: run.name, env: run.env },
    runs: required,
    stopAfter: 1,
    load: condition.load,
    countTimeouts: true,
    deadline,
    now: port.now,
    runLimitMs: port.runLimitMs ?? RUN_LIMIT_MS,
    signal,
    queue: port.queue,
    save: (result) => (after = result),
    ...(plan && { around: delayed(port, run, plan, deadline) }),
  });
  if (signal.aborted) throw interrupted();
  const seen = after?.errorLines.join("; ") ?? "";
  if (after?.failures) throw fail("notReproduced", `still failing: ${after.failures} of ${after.runs} runs failed: ${seen}`);
  if (after?.errors) throw fail("error", `the target test did not run: ${seen}`);
  if (!finished || !after) throw fail("outOfTime", `the run's deadline passed after ${after?.runs ?? 0} of ${required} passes`);
  if (contentHash(port.git, run.worktree) !== tree) throw fail("weakProof", `${run.worktree} changed while it was being proven: run prove again`);

  const { startedAt } = chosen.repro;
  const proof: Omit<Proof, "digest"> = {
    version: 1,
    id: run.id,
    at: port.now().toISOString(),
    baseSha: run.baseSha,
    tree,
    platform: process.platform,
    cpus,
    condition,
    before: { startedAt, runs: chosen.result.runs, failures: chosen.result.failures },
    required,
    after: { runs: after.runs, medianMs: after.medianMs },
    changed: rules.changed,
    unchecked: rules.unchecked,
    ...(opts.evidence && { timeoutEvidence: opts.evidence }),
  };
  writeProof(dir, proof);
  port.print(
    opts.json
      ? JSON.stringify(proof)
      : [
          `proven: ${after.runs}/${required} passes in ${condition.mode} mode (before: ${proof.before.failures}/${proof.before.runs} failed)`,
          ...(condition.delayMoved ? [`delay moved from ${condition.delayMoved.file}: ${condition.delayMoved.before}`] : []),
          ...(rules.unchecked.length ? [`not checked by any rule: ${rules.unchecked.join(", ")}`] : []),
        ].join("\n"),
  );
}

export async function runProve(argv: string[], port: ProvePort): Promise<number> {
  const opts = options(argv, port);
  const run = listRuns(port.home).find((r) => r.id === opts.id)?.run;
  if (!run) throw fail("usage", `no run for flake ${opts.id}: run ci flake start ${opts.id} first`);
  const dir = runDir(port.home, run.id);
  const release = withLock(port.home, port.self, port.processStart, () => claimRun(dir, port.self, port.processStart));
  const stop = new AbortController();
  const abort = (): void => stop.abort();
  const signals = port.signals ?? process;
  SIGNALS.forEach((s) => signals.on(s, abort));
  try {
    await restoreDelay(dir, run.worktree, packageRebuild(port, run), port.warn);
    if (port.now().getTime() >= Date.parse(run.deadline)) throw fail("outOfTime", `the deadline of flake ${run.id} passed (${run.deadline})`);
    if (run.status !== "ready" || run.finished) throw fail("usage", `the run of flake ${run.id} is not ready or already finished`);
    rmSync(join(dir, "proof.json"), { force: true });
    await prove(port, run, opts, stop.signal);
    return EXIT.ok;
  } finally {
    SIGNALS.forEach((s) => signals.off(s, abort));
    release();
  }
}
