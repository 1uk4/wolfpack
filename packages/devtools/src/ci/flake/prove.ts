/**
 * ci flake prove <id> [--timeout-evidence '<one line>'] [--json] [--log <file>]
 * Proves a fix: it breaks none of the rules, and passes N times in a row under the condition that reproduced the flake.
 * N comes from the measured failure rate. Success writes <run dir>/proof.json; anything else leaves none.
 */
import { rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../../errors.js";
import { EXIT } from "../exit.js";
import { claimRun, type DelayPlan, markerFile, planDelay, restoreDelay } from "./delay.js";
import { fastestRun, interrupted, measure, type ModeResult, noRoom } from "./modes.js";
import { flagBlock, type Proof, writeProof } from "./proof.js";
import { canRunAlone, ciTimedOut, delayed, type Mode, PASSES, qualifies, readRepros, type Repro, type ReproPort, targetOf, wholeBudgetMs } from "./repro.js";
import { checkRules } from "./rules.js";
import { packageRebuild, setUpRun } from "./start.js";
import { contentHash, listRuns, runDir, type RunState, withLock } from "./state.js";

const USAGE = "Usage: ci flake prove <id> [--timeout-evidence '<one line>'] [--json] [--log <file>]";

export type ProvePort = ReproPort;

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
        "timeout-evidence": { type: "string" },
        json: { type: "boolean", default: false },
        log: { type: "string", default: join(port.home, "log.jsonl") },
      },
    });
  } catch {
    throw fail("usage", USAGE);
  }
  const [id = "", ...more] = parsed.positionals;
  const { json, log } = parsed.values;
  const evidence = parsed.values["timeout-evidence"]?.trim();
  if (more.length || !/^[0-9a-f]{12}$/.test(id) || evidence?.includes("\n")) throw fail("usage", USAGE);
  return { id, evidence, json, log };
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
        .filter(([mode, result]) => qualifies(mode, result, repro.delay))
        .map(([mode, result]) => ({ repro, mode, result, rate: result.failures / (result.runs - result.errors - result.ignoredTimeouts) })),
    );
  return candidates.sort((a, b) => b.rate - a.rate || a.result.medianMs - b.result.medianMs)[0];
}

const passesNeeded = (rate: number, { min, max }: { min: number; max: number }): number =>
  rate >= 1 ? min : Math.min(max, Math.max(min, Math.ceil(Math.log(DOUBT) / Math.log(1 - rate))));

/**
 * Stops before the first run when the passes cannot fit. Hopeless is judged from unloaded, undelayed passes; whether they
 * fit tonight, from the condition's fastest run (the median of a mode that times out is inflated).
 */
function requireRoom(run: RunState, repros: Repro[], { repro, result }: Condition, passes: number, leftMs: number): void {
  const plain = fastestRun(
    repros.filter((r) => r.baseSha === run.baseSha && r.platform === repro.platform && r.cpus === repro.cpus).flatMap((r) => r.modes.plain?.passMs ?? []),
  );
  const budgetMs = wholeBudgetMs(run);
  const hopeless = plain !== undefined && budgetMs !== undefined && plain * passes > budgetMs;
  const fastestMs = hopeless ? plain : Math.min(...result.durationsMs);
  const error = noRoom({ passes, alone: repro.alone, fastestMs, leftMs, budgetMs: hopeless ? budgetMs : undefined });
  if (error) throw error;
}

/** The recorded delay, at the recorded line only: a delay put anywhere else could miss the race. */
async function replayDelay(worktree: string, marker: string, { mode, result, repro }: Condition): Promise<{ plan?: DelayPlan; condition: Proof["condition"] }> {
  if (mode !== "delay" || !repro.delay) return { condition: { mode, load: result.load } };
  const unfit = (why: string): CliError => fail("weakProof", `the recorded delay no longer fits (${why}): the proof is weak, write it up and open no PR`);
  const recorded = repro.delay.wait ?? "await";
  const plan = await planDelay(worktree, repro.delay, marker).catch((err: unknown) => {
    throw unfit((err as Error).message);
  });
  if (plan.wait !== recorded) throw unfit(`it was recorded as "${recorded}", that line now needs "${plan.wait}"`);
  return { plan, condition: { mode, delay: repro.delay } };
}

/** A timeout seen in CI or in a repro without a delay: one the fixer's own delay caused proves nothing. */
const sawTimeout = (port: ProvePort, run: RunState, log: string, repros: Repro[]): boolean =>
  ciTimedOut(port, log, run) ||
  repros.some((r) => r.baseSha === run.baseSha && [r.modes.plain, r.modes.load].some((m) => m?.errorLines.some((l) => /timed out/i.test(l))));

async function prove(port: ProvePort, run: RunState, opts: Options, signal: AbortSignal): Promise<void> {
  const dir = runDir(port.home, run.id);
  const tree = contentHash(port.git, run.worktree);
  if (tree === port.git(["-C", run.worktree, "rev-parse", `${run.baseSha}^{tree}`]).trim())
    throw fail("usage", `no fix to prove: ${run.worktree} is as ${run.baseSha}`);
  const cpus = port.cpus ?? availableParallelism();
  const repros = readRepros(dir);
  const chosen = pickCondition(repros, run.baseSha, cpus);
  if (!chosen) throw fail("notReproduced", `no recorded failure to prove against (2 on this base and machine): run ci flake repro ${run.id}`);
  const { plan, condition } = await replayDelay(run.worktree, markerFile(dir), chosen);

  const rules = checkRules(port.git, run.worktree, run.baseSha, tree, {
    text: opts.evidence,
    timedOut: !!opts.evidence && sawTimeout(port, run, opts.log, repros),
    file: run.file,
    name: run.name,
  });
  if (rules.violations.length) throw fail("weakProof", `the fix weakens the checks:\n${rules.violations.join("\n")}`);

  const required = passesNeeded(chosen.rate, port.passes ?? PASSES);
  await setUpRun(port, run);
  const { alone } = chosen.repro;
  if (alone && !(await canRunAlone(port, run, signal)))
    throw fail(
      "weakProof",
      `the repro ran the target test alone, but in ${run.worktree} a name pattern no longer singles it out: before and after must be measured the same way`,
    );
  const deadline = Date.parse(run.deadline);
  requireRoom(run, repros, chosen, required, deadline - port.now().getTime());

  let after: ModeResult | undefined;
  const finished = await measure({
    target: { ...targetOf(run), alone },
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
    ...(plan && { around: delayed(port, run, plan, deadline), marker: markerFile(dir), requireHit: true }),
  });
  if (signal.aborted) throw interrupted();
  const seen = after?.errorLines.join("; ") ?? "";
  if (after?.failures) throw fail("notReproduced", `still failing: ${after.failures} of ${after.runs} runs failed: ${seen}`);
  if (after?.errors) throw fail("error", `the target test did not run, or its run failed: ${seen}`);
  if (plan && after && after.hits! < after.runs)
    throw fail("weakProof", `the delay never ran in a passing run (${after.hits} of ${after.runs} reached it): the proof is weak, write it up and open no PR`);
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
    condition: { ...condition, ...(alone && { alone }) },
    before: { startedAt, runs: chosen.result.runs, failures: chosen.result.failures },
    required,
    after: { runs: after.runs, medianMs: after.medianMs },
    changed: rules.changed,
    unchecked: rules.unchecked,
    flags: rules.flags,
    ...(opts.evidence && { timeoutEvidence: opts.evidence }),
  };
  writeProof(dir, proof);
  port.print(
    opts.json
      ? JSON.stringify(proof)
      : [
          `proven: ${after.runs}/${required} passes in ${condition.mode} mode (before: ${proof.before.failures}/${proof.before.runs} failed)`,
          ...(alone ? ["only the target test was run, not the whole file (before and after): say so in the PR"] : []),
          ...(rules.unchecked.length ? [`not checked by any rule: ${rules.unchecked.join(", ")}`] : []),
          ...(rules.flags.length
            ? ["", "FLAGS: finish accepts this fix only as a DRAFT PR with these lines in its description:", "", flagBlock(rules.flags)]
            : []),
        ].join("\n"),
  );
}

export async function runProve(argv: string[], port: ProvePort): Promise<number> {
  const opts = options(argv, port);
  const run = listRuns(port.home).find((r) => r.id === opts.id)?.run;
  if (!run) throw fail("usage", `no run for flake ${opts.id}: run ci flake start ${opts.id} first`);
  const dir = runDir(port.home, run.id);
  // First: whatever this run of prove ends in, an earlier proof no longer stands.
  rmSync(join(dir, "proof.json"), { force: true });
  const release = withLock(port.home, port.self, port.processStart, () => claimRun(dir, port.self, port.processStart));
  const stop = new AbortController();
  const abort = (): void => stop.abort();
  const signals = port.signals ?? process;
  SIGNALS.forEach((s) => signals.on(s, abort));
  try {
    await restoreDelay(dir, run.worktree, packageRebuild(port, run), port.warn);
    if (port.now().getTime() >= Date.parse(run.deadline)) throw fail("outOfTime", `the deadline of flake ${run.id} passed (${run.deadline})`);
    if (run.status !== "ready" || run.finished) throw fail("usage", `the run of flake ${run.id} is not ready or already finished`);
    await prove(port, run, opts, stop.signal);
    return EXIT.ok;
  } finally {
    SIGNALS.forEach((s) => signals.off(s, abort));
    release();
  }
}
