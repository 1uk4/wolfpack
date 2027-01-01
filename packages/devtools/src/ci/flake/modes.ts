/** One way of running the target repeatedly (plain, under load, delayed), inside one test queue ticket, up to the run's deadline. */
import { existsSync, rmSync } from "node:fs";
import { CliError } from "../../errors.js";
import { openQueue, QueueCancelled, QUEUE_TIMEOUT_MS } from "../../test-queue.js";
import { EXIT } from "../exit.js";
import { type LoadPlan, startLoad } from "./load.js";
import { runOnce, type Target } from "./runner.js";

export interface ModeResult {
  runs: number;
  failures: number;
  /** Runs in which the target did not run. */
  errors: number;
  /** Timeouts that are not counted: caused by the delay, while CI failed differently. */
  ignoredTimeouts: number;
  errorLines: string[];
  /** How long the passing runs took. */
  passMs?: number[];
  medianMs: number;
  durationsMs: number[];
  load?: LoadPlan;
  /** Delay mode: the runs in which the delayed line ran. */
  hits?: number;
}

export interface Measure {
  target: Target;
  runs: number;
  /**
   * Passes a proof will need: stop with an error once they cannot fit before the deadline. Judged in plain mode only.
   * budgetMs is all a run has, start to deadline; without it the flake is never called hopeless.
   */
  needs?: { passes: number; budgetMs?: number | undefined } | undefined;
  /** Failures, and errors, after which no more runs start (5). */
  stopAfter?: number;
  load?: LoadPlan | undefined;
  countTimeouts: boolean;
  /** The file a delayed line appends to; looked for after every run. */
  marker?: string | undefined;
  /** No more runs after one that did not reach the marker. */
  requireHit?: boolean;
  deadline: number;
  now: () => Date;
  runLimitMs: number;
  signal: AbortSignal;
  /** Stands in for one run of the target; tests give it durations. */
  runOnce?: typeof runOnce | undefined;
  queue: { dir?: string | undefined; slots: number };
  /** Called with the result so far after every run. */
  save: (result: ModeResult) => void;
  /** Wraps the runs, once the ticket is held (the delay goes in and out here). */
  around?: (runs: () => Promise<boolean>) => Promise<boolean>;
}

const STOP_AFTER = 5;

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
};

export const interrupted = (): CliError => new CliError("interrupted", "stopped by a signal", { exitCode: EXIT.error });

/**
 * The time a pass takes, as far as runs say: the fastest passing run of two or more, as a first one may be cold. Without any
 * pass, of the runs stopped at their own limit, two of them, as a single hang is not the rule. Failures say nothing: they
 * may be slow only because they fail (a wait that times out).
 */
export function fastestRun(passMs: number[], killedMs: number[] = []): number | undefined {
  const seen = passMs.length >= 2 ? passMs : !passMs.length && killedMs.length >= 2 ? killedMs : [];
  return seen.length ? Math.min(...seen) : undefined;
}

/**
 * The error when `passes` runs of fastestMs no longer fit in leftMs. Only one that a whole run (budgetMs) could not hold
 * either is hopeless, and may be parked; otherwise this night is just too far gone.
 */
export function noRoom({
  passes,
  alone,
  fastestMs,
  leftMs,
  budgetMs,
}: {
  passes: number;
  alone?: boolean | undefined;
  fastestMs: number;
  leftMs: number;
  budgetMs?: number | undefined;
}): CliError | undefined {
  if (fastestMs * passes <= leftMs) return undefined;
  const took = `a run of ${alone ? "the test alone" : "the whole file"} takes ${Math.ceil(fastestMs / 1000)}s or more`;
  const message =
    budgetMs !== undefined && fastestMs * passes > budgetMs
      ? `${passes} passes cannot fit before the deadline: ${took} and a whole run has ${Math.round(budgetMs / 1000)}s. Finish as parked: another night measures the same`
      : `${passes} passes no longer fit in the time left tonight: ${took} and ${Math.max(0, Math.round(leftMs / 1000))}s are left. Finish as failed: out of time`;
  return new CliError("outOfTime", message, { exitCode: EXIT.outOfTime });
}

async function repeat(m: Measure, onSpawn: (pgid: number) => Promise<void>): Promise<boolean> {
  const result: ModeResult = {
    runs: 0,
    failures: 0,
    errors: 0,
    ignoredTimeouts: 0,
    errorLines: [],
    passMs: [],
    medianMs: 0,
    durationsMs: [],
    ...(m.load && { load: m.load }),
    ...(m.marker && { hits: 0 }),
  };
  const left = (): number => m.deadline - m.now().getTime();
  const killedMs: number[] = [];
  // Loaded and delayed runs are slower than the ones a proof may need.
  const needs = m.load || m.marker ? undefined : m.needs;
  const stop = m.load && left() > 0 ? startLoad(m.load, left()) : undefined;
  const stopAfter = m.stopAfter ?? STOP_AFTER;
  try {
    while (result.runs < m.runs && result.failures < stopAfter && result.errors < stopAfter) {
      if (m.signal.aborted) throw interrupted();
      const remaining = left();
      if (remaining <= 0) return false;
      const limitMs = Math.min(m.runLimitMs, remaining);
      if (m.marker) rmSync(m.marker, { force: true });
      const run = await (m.runOnce ?? runOnce)(m.target, { limitMs, pinnedCpus: m.load?.pinnedCpus, signal: m.signal, onSpawn });
      if (m.signal.aborted) throw interrupted();
      // Cut off by the deadline, not by its own limit: says nothing about the test.
      if (run.killed && remaining < m.runLimitMs) return false;
      result.runs++;
      const missed = !!m.marker && !existsSync(m.marker);
      if (m.marker && !missed) result.hits!++;
      result.durationsMs.push(run.ms);
      result.medianMs = median(result.durationsMs);
      if (run.outcome === "error") result.errors++;
      else if (run.outcome === "timeout" && !m.countTimeouts) result.ignoredTimeouts++;
      else if (run.outcome !== "pass") result.failures++;
      if (run.error && !result.errorLines.includes(run.error) && result.errorLines.length < STOP_AFTER) result.errorLines.push(run.error);
      if (run.outcome === "pass") result.passMs!.push(run.ms);
      m.save(result);
      if (run.killed) killedMs.push(run.ms);
      const fastestMs = needs && fastestRun(result.passMs!, killedMs);
      const tooSlow = needs && fastestMs !== undefined && noRoom({ ...needs, alone: m.target.alone, fastestMs, leftMs: left() });
      if (tooSlow) throw tooSlow;
      if (missed && m.requireHit) break;
    }
    return true;
  } finally {
    await stop?.();
  }
}

type Ticketed = Pick<Measure, "target" | "deadline" | "now" | "signal" | "queue">;

/** `work` inside one test queue ticket; undefined when the deadline passed before it could start. */
export async function withTicket<T>(m: Ticketed, work: (onSpawn: (pgid: number) => Promise<void>) => Promise<T>): Promise<T | undefined> {
  const left = m.deadline - m.now().getTime();
  if (left <= 0) return undefined;
  const queue = openQueue({ slots: m.queue.slots, ...(m.queue.dir ? { dir: m.queue.dir } : {}) });
  const info = { wolf: process.env.WOLF_NAME || "flake", cwd: m.target.worktree, args: ["ci", "flake", "repro", m.target.file] };
  const ticket = await queue
    .enqueue(info, () => m.signal.aborted)
    .catch((err: unknown) => {
      throw err instanceof QueueCancelled ? interrupted() : err;
    });
  let wake = (): void => {};
  const aborted = new Promise<"aborted">((resolve) => (wake = () => resolve("aborted")));
  m.signal.addEventListener("abort", wake);
  try {
    if (m.signal.aborted) throw interrupted();
    const turn = queue.waitTurn(ticket, { timeoutMs: Math.min(left, QUEUE_TIMEOUT_MS) });
    turn.catch(() => {}); // after a signal the ticket is released and the wait ends in an error nobody reads
    const verdict = await Promise.race([turn, aborted]);
    if (verdict === "aborted") throw interrupted();
    if (!verdict.admitted) {
      if (m.now().getTime() >= m.deadline) return undefined;
      throw new CliError("busy", "no test slot became free", { exitCode: EXIT.busy });
    }
    return await work((pgid) => queue.setChild(ticket, { pgid }));
  } finally {
    m.signal.removeEventListener("abort", wake);
    await queue.release(ticket);
  }
}

/** False when the deadline ended it early; what ran until then has been saved. */
export async function measure(m: Measure): Promise<boolean> {
  const finished = await withTicket(m, (onSpawn) => {
    const runs = (): Promise<boolean> => repeat(m, onSpawn);
    return m.around ? m.around(runs) : runs();
  });
  return finished ?? false;
}
