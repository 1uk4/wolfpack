/**
 * ci flake repro <id> [--delay <file> --before '<exact line>' --ms <1..2000>] [--json] [--log <file>]
 * Measures how often the run's test fails on the original code: plainly, under CPU load, and with a timer before one line.
 * Plain and load results are measured once per run: a delayed repro reuses them, and runs its delay first when it has none.
 * A file that took more than 20 s in CI is too slow to repeat: then only the target test runs, when a name pattern singles
 * it out. That is chosen once per run, before the first measurement, and prove measures the same way.
 * The results and their exact conditions are added to <run dir>/repro.json.
 */
import type { EventEmitter } from "node:events";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../../errors.js";
import { EXIT } from "../exit.js";
import { claimRun, type Delay, type DelayPlan, insertDelay, markerFile, planDelay, restoreDelay } from "./delay.js";
import { planLoad } from "./load.js";
import { interrupted, measure, type Measure, type ModeResult, withTicket } from "./modes.js";
import { groupTests } from "./next.js";
import { singlesOut, type Target } from "./runner.js";
import { packageRebuild, setUpRun, type StartPort } from "./start.js";
import { contentHash, isActive, listRuns, runDir, type RunState, withLock } from "./state.js";

const USAGE = "Usage: ci flake repro <id> [--delay <file> --before '<exact line>' --ms <1..2000>] [--json] [--log <file>]";

export type Mode = "plain" | "load" | "delay";

export interface ReproPort extends StartPort {
  queue: { dir?: string; slots: number };
  /** Runs per mode (20, 20, 10) and the limit of one run (120 s). */
  runs?: Record<Mode, number>;
  runLimitMs?: number;
  /** Bounds of the passes prove requires (50, 300). */
  passes?: { min: number; max: number };
  cpus?: number;
  /** See Measure. */
  runOnce?: Measure["runOnce"];
  signals?: EventEmitter;
}

export interface Repro {
  startedAt: string;
  baseSha: string;
  platform: string;
  cpus: number;
  /** False when the deadline or a failure ended it early. */
  complete: boolean;
  delay?: Delay;
  /** Only the target test ran, not the whole file. */
  alone?: boolean;
  /** How long the whole file took in CI. */
  fileMs?: number;
  /** When only the delay was measured: the start of the repro holding this run's plain and load results. */
  reusedFrom?: string;
  modes: Partial<Record<Mode, ModeResult>>;
}

const RUNS: Record<Mode, number> = { plain: 20, load: 20, delay: 10 };
const RUN_LIMIT_MS = 120_000;
export const PASSES = { min: 50, max: 300 };
/**
 * About 100 runs (plain, load, delay, then 50 passes) and the fix share a 45 minute night, so a file over 20 s cannot be
 * repeated whole. CI's own time for it is known before anything runs.
 */
const SLOW_FILE_MS = 20_000;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const usage = (message: string): CliError => new CliError("usage", message, { exitCode: EXIT.usage });

function options(argv: string[], port: ReproPort) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        delay: { type: "string" },
        before: { type: "string" },
        ms: { type: "string" },
        json: { type: "boolean", default: false },
        log: { type: "string", default: join(port.home, "log.jsonl") },
      },
    });
  } catch {
    throw usage(USAGE);
  }
  const [id = "", ...more] = parsed.positionals;
  const { delay: file, before, ms, json, log } = parsed.values;
  if (more.length || !/^[0-9a-f]{12}$/.test(id)) throw usage(USAGE);
  if (file === undefined && before === undefined && ms === undefined) return { id, json, log };
  const wait = Number(ms);
  if (file === undefined || before === undefined || !Number.isInteger(wait) || wait < 1 || wait > 2000) throw usage(USAGE);
  return { id, json, log, delay: { file, before, ms: wait } };
}

function requireOriginal(port: ReproPort, run: RunState): void {
  const base = port.git(["-C", run.worktree, "rev-parse", `${run.baseSha}^{tree}`]).trim();
  if (contentHash(port.git, run.worktree) !== base)
    throw usage(`repro measures the original code, but ${run.worktree} differs from ${run.baseSha}: check git status and git log there`);
}

/** Whether CI's newest failure of this test was itself a timeout. */
export function ciTimedOut(port: ReproPort, log: string, run: RunState): boolean {
  const test = groupTests(port, { log, base: run.baseSha }).find((t) => t.ids.has(run.id));
  const newest = [...(test?.list ?? [])].sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0];
  return /timed out/i.test(newest?.error ?? "");
}

/** The repros recorded in a run directory; none when there is no readable repro.json. */
export function readRepros(dir: string): Repro[] {
  try {
    return (JSON.parse(readFileSync(join(dir, "repro.json"), "utf8")) as { repros: Repro[] }).repros;
  } catch {
    return [];
  }
}

/** Adds this repro to <run dir>/repro.json, or updates it there; written whole, then renamed into place. */
function recorder(dir: string): (repro: Repro) => void {
  const file = join(dir, "repro.json");
  const earlier = readRepros(dir);
  return (repro) => {
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ version: 1, repros: [...earlier, repro] }, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
  };
}

/** Whether prove can take this result as its condition: it failed twice and, with a delay, the delay ran in every run. */
export const qualifies = (mode: Mode, result: ModeResult, delay: Delay | undefined): boolean =>
  result.failures >= 2 && (mode !== "delay" || (!!delay && result.hits === result.runs));

const reproducedBy = (repro: Repro): Mode[] =>
  (Object.entries(repro.modes) as [Mode, ModeResult][]).filter(([mode, result]) => qualifies(mode, result, repro.delay)).map(([mode]) => mode);

function verdict(repro: Repro): string {
  const by = reproducedBy(repro);
  const delayed = repro.modes.delay;
  const unfit = delayed && delayed.failures >= 2 && !by.includes("delay");
  const why = unfit ? `: the delay failed ${delayed.failures} times but ran in only ${delayed.hits} of ${delayed.runs} runs` : "";
  return by.length ? `reproduced by: ${by.join(", ")}${why && ` (not by the delay${why})`}` : `not reproduced${why}`;
}

/** Every run so far was an error: the target test never ran, so nothing was measured. */
const neverRan = (repro: Repro): boolean => Object.values(repro.modes).every((m) => m.errors === m.runs);

/** The newest repro of this run with whole plain and load results, taken on the same code and machine. */
function earlierUnloaded(repros: Repro[], now: Repro, counts: Record<Mode, number>): Repro | undefined {
  const whole = (mode: "plain" | "load", m: ModeResult | undefined): boolean =>
    !!m && m.errors < m.runs && (m.runs >= counts[mode] || m.failures >= 5 || m.errors >= 5);
  return [...repros]
    .reverse()
    .find(
      (r) => r.baseSha === now.baseSha && r.platform === now.platform && r.cpus === now.cpus && whole("plain", r.modes.plain) && whole("load", r.modes.load),
    );
}

/** The repro as reported: reused plain and load results in front of what it measured, always in the same order. */
function withReused(repro: Repro, earlier: Repro | undefined): Repro {
  const all = { ...earlier?.modes, ...repro.modes };
  if (earlier) Object.assign(all, { plain: earlier.modes.plain, load: earlier.modes.load }, repro.modes.delay && { delay: repro.modes.delay });
  const modes = Object.fromEntries((["plain", "load", "delay"] as const).flatMap((mode) => (all[mode] ? [[mode, all[mode]]] : [])));
  return { ...repro, modes };
}

function report(repro: Repro): string {
  const modes = Object.entries(repro.modes);
  const head = modes.map(([mode, m]) => `${mode} ${m.failures}/${m.runs}${m.errors ? ` (${m.errors} errors)` : ""}`).join(" · ");
  const details = modes.map(([mode, m]) =>
    [
      `${mode}: median ${m.medianMs} ms${m.ignoredTimeouts ? `, ${m.ignoredTimeouts} timeouts not counted` : ""}${m.hits === undefined ? "" : `, delay ran in ${m.hits}/${m.runs} runs`}`,
      ...m.errorLines.map((line) => `  ${line}`),
    ].join("\n"),
  );
  const reused = repro.reusedFrom ? [`plain and load: from the repro of ${repro.reusedFrom}`] : [];
  const unsure = repro.alone && !reproducedBy(repro).length ? ["the other tests in the file were left out, so this is no proof there is no flake"] : [];
  return [head, ...scope(repro), ...reused, ...details, verdict(repro), ...unsure].join("\n");
}

/** The delay goes in once the test slot is held, and is taken out again whatever happens. */
export function delayed(port: ReproPort, run: RunState, plan: DelayPlan, deadline: number): NonNullable<Measure["around"]> {
  const dir = runDir(port.home, run.id);
  return async (runs) => {
    try {
      await insertDelay(dir, run.worktree, plan, packageRebuild(port, run, deadline - port.now().getTime()));
      return await runs();
    } finally {
      await restoreDelay(dir, run.worktree, packageRebuild(port, run), port.warn);
    }
  };
}

/**
 * The time a whole run of this flake has, for calling its passes hopeless; undefined when that must not be said: CI's time
 * for a vitest file is unknown (no job log), so a slow file ran whole where its test might have run alone.
 */
export function wholeBudgetMs(run: RunState): number | undefined {
  if (run.fileMs === undefined && !run.file.startsWith("apps/console/")) return undefined;
  return Date.parse(run.deadline) - Date.parse(run.createdAt);
}

/** What every run of this flake's test measures; `alone` is added by whoever chose it. */
export const targetOf = (run: RunState): Target => ({ worktree: run.worktree, file: run.file, name: run.name, env: run.env });

/** Whether a name pattern singles out the target in the worktree as it is now. */
export async function canRunAlone(port: ReproPort, run: RunState, signal: AbortSignal): Promise<boolean> {
  const at = { target: targetOf(run), deadline: Date.parse(run.deadline), now: port.now, signal, queue: port.queue };
  const found = await withTicket(at, (onSpawn) =>
    singlesOut(at.target, { limitMs: Math.min(port.runLimitMs ?? RUN_LIMIT_MS, at.deadline - port.now().getTime()), signal, onSpawn }),
  );
  if (signal.aborted) throw interrupted();
  if (found === undefined) throw new CliError("outOfTime", `the run's deadline passed`, { exitCode: EXIT.outOfTime });
  return found;
}

/** The run's earlier choice, else: a slow file's target runs alone when it can. */
async function chooseAlone(port: ReproPort, run: RunState, signal: AbortSignal): Promise<boolean> {
  const [first] = readRepros(runDir(port.home, run.id));
  if (first) return !!first.alone;
  return (run.fileMs ?? 0) > SLOW_FILE_MS && (await canRunAlone(port, run, signal));
}

/** What a slow file's repro ran, for the report. */
function scope({ alone, fileMs = 0 }: Repro): string[] {
  const took = `${Math.round(fileMs / 1000)}s in CI`;
  if (alone) return [`only the target test ran (the whole file took ${took}); prove will do the same`];
  return fileMs > SLOW_FILE_MS ? [`the whole file ran, though it took ${took}: a name pattern does not single it out`] : [];
}

async function measureAll(port: ReproPort, run: RunState, opts: ReturnType<typeof options>, signal: AbortSignal): Promise<Repro> {
  requireOriginal(port, run);
  // An earlier prove may have left its build behind: measure what the original source builds.
  await setUpRun(port, run);
  const plan = opts.delay && (await planDelay(run.worktree, opts.delay, markerFile(runDir(port.home, run.id))));
  const cpus = port.cpus ?? availableParallelism();
  const deadline = Date.parse(run.deadline);
  const alone = await chooseAlone(port, run, signal);
  const repro: Repro = {
    startedAt: port.now().toISOString(),
    baseSha: run.baseSha,
    platform: process.platform,
    cpus,
    complete: false,
    ...(alone && { alone }),
    ...(run.fileMs && { fileMs: run.fileMs }),
    ...(opts.delay && plan && { delay: { ...opts.delay, wait: plan.wait } }),
    modes: {},
  };
  const countDelayTimeouts = !!plan && ciTimedOut(port, opts.log, run);
  const record = recorder(runDir(port.home, run.id));
  const counts = port.runs ?? RUNS;
  const earlier = plan && earlierUnloaded(readRepros(runDir(port.home, run.id)), repro, counts);
  if (earlier) repro.reusedFrom = earlier.startedAt;
  // The delay goes first: it is what the fixer is waiting to see.
  const modes: Mode[] = !plan ? ["plain", "load"] : earlier ? ["delay"] : ["delay", "plain", "load"];
  record(repro);
  for (const mode of modes) {
    const finished = await measure({
      target: { ...targetOf(run), alone },
      needs: { passes: (port.passes ?? PASSES).min, budgetMs: wholeBudgetMs(run) },
      runs: counts[mode],
      load: mode === "load" ? planLoad(cpus) : undefined,
      countTimeouts: mode !== "delay" || countDelayTimeouts,
      deadline,
      now: port.now,
      runLimitMs: port.runLimitMs ?? RUN_LIMIT_MS,
      signal,
      queue: port.queue,
      runOnce: port.runOnce,
      save: (result) => {
        repro.modes[mode] = result;
        record(repro);
      },
      ...(mode === "delay" && plan && { around: delayed(port, run, plan, deadline), marker: markerFile(runDir(port.home, run.id)) }),
    });
    const ran = repro.modes[mode];
    if (ran?.hits === 0 && ran.runs) port.warn(`the delay never ran in ${ran.runs} runs: the test does not reach that line of ${opts.delay?.file}`);
    if (!finished) return withReused(repro, earlier);
  }
  repro.complete = true;
  record(repro);
  return withReused(repro, earlier);
}

export async function runRepro(argv: string[], port: ReproPort): Promise<number> {
  const opts = options(argv, port);
  const run = listRuns(port.home).find((r) => r.id === opts.id)?.run;
  if (!run) throw usage(`no run for flake ${opts.id}: run ci flake start ${opts.id} first`);
  const dir = runDir(port.home, run.id);
  const release = withLock(port.home, port.self, port.processStart, () => claimRun(dir, port.self, port.processStart));
  const stop = new AbortController();
  const abort = (): void => stop.abort();
  const signals = port.signals ?? process;
  SIGNALS.forEach((s) => signals.on(s, abort));
  try {
    await restoreDelay(dir, run.worktree, packageRebuild(port, run), port.warn);
    if (run.status !== "ready" || !isActive(run, port.now(), port.processStart))
      throw usage(`the run of flake ${run.id} is not ready and active (deadline ${run.deadline})`);
    const repro = await measureAll(port, run, opts, stop.signal);
    if (stop.signal.aborted) throw interrupted();
    port.print(
      opts.json ? JSON.stringify({ id: run.id, reproduced: reproducedBy(repro).length > 0, reproducedBy: reproducedBy(repro), ...repro }) : report(repro),
    );
    if (!repro.complete)
      throw new CliError("outOfTime", `the run's deadline passed; partial results are in ${join(dir, "repro.json")}`, { exitCode: EXIT.outOfTime });
    if (neverRan(repro)) {
      const first = Object.values(repro.modes).flatMap((m) => m.errorLines)[0];
      throw new CliError("error", `the target test never ran: ${first}; see ${join(dir, "repro.json")}`, { exitCode: EXIT.error });
    }
    return reproducedBy(repro).length ? EXIT.ok : EXIT.notReproduced;
  } finally {
    SIGNALS.forEach((s) => signals.off(s, abort));
    release();
  }
}
