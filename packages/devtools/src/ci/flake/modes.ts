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
  medianMs: number;
  durationsMs: number[];
  load?: LoadPlan;
  /** Delay mode: the runs in which the delayed line ran. */
  hits?: number;
}

export interface Measure {
  target: Target;
  runs: number;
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

async function repeat(m: Measure, onSpawn: (pgid: number) => Promise<void>): Promise<boolean> {
  const result: ModeResult = {
    runs: 0,
    failures: 0,
    errors: 0,
    ignoredTimeouts: 0,
    errorLines: [],
    medianMs: 0,
    durationsMs: [],
    ...(m.load && { load: m.load }),
    ...(m.marker && { hits: 0 }),
  };
  const left = (): number => m.deadline - m.now().getTime();
  const stop = m.load && left() > 0 ? startLoad(m.load, left()) : undefined;
  const stopAfter = m.stopAfter ?? STOP_AFTER;
  try {
    while (result.runs < m.runs && result.failures < stopAfter && result.errors < stopAfter) {
      if (m.signal.aborted) throw interrupted();
      const remaining = left();
      if (remaining <= 0) return false;
      const limitMs = Math.min(m.runLimitMs, remaining);
      if (m.marker) rmSync(m.marker, { force: true });
      const run = await runOnce(m.target, { limitMs, pinnedCpus: m.load?.pinnedCpus, signal: m.signal, onSpawn });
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
      m.save(result);
      if (missed && m.requireHit) break;
    }
    return true;
  } finally {
    stop?.();
  }
}

/** False when the deadline ended it early; what ran until then has been saved. */
export async function measure(m: Measure): Promise<boolean> {
  const left = m.deadline - m.now().getTime();
  if (left <= 0) return false;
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
      if (m.now().getTime() >= m.deadline) return false;
      throw new CliError("busy", "no test slot became free", { exitCode: EXIT.busy });
    }
    const runs = (): Promise<boolean> => repeat(m, (pgid) => queue.setChild(ticket, { pgid }));
    return await (m.around ? m.around(runs) : runs());
  } finally {
    m.signal.removeEventListener("abort", wake);
    await queue.release(ticket);
  }
}
