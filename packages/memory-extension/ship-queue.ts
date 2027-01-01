/** In memory, per wolf: the distills task_done runs after its reply, one at a time. A failed one is tried again later; a restart drops them all, and the start-up sweep and the final pass take them up. */
import {
  distillTaskToFeature,
  rollupToParent,
  runFinalPass,
  sweepPendingDistills,
  type ShipDistillResult,
  type SweepClient,
  type WorkRecordStore,
} from "@wolfpack/memory";
import { roleOfWorkKind } from "@wolfpack/kb-core";
import type { Engine } from "@wolfpack/engine";
import { GraduationError } from "./memory-actions.js";
import { GRADUATION_TIMEOUT_MS, shipAndRollup, type WorkClient } from "./work-client.js";

type Job = { id: string; featureId: string; done: Promise<void> };
const queues = new Map<string, { tail: Promise<void>; jobs: Set<Job> }>();
const writes = new Map<string, Promise<unknown>>();

export const NOTES_PENDING = "Notes for a just-shipped task are still being written";

/** "done" when `work` settled, else why the wait ended first. */
function within(work: Promise<unknown>, ms: number, signal?: AbortSignal): Promise<"done" | "limit" | "aborted"> {
  return new Promise((resolve) => {
    const end = (how: "done" | "limit" | "aborted") => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(how);
    };
    const abort = () => end("aborted");
    const timer = setTimeout(() => end("limit"), ms);
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    void work.then(
      () => end("done"),
      () => end("done"),
    );
  });
}

/** `jobLimitMs`: a job that hangs is left behind, so the ones after it still run. */
function queueShip(den: string, ids: { id: string; featureId: string }, run: () => Promise<unknown>, jobLimitMs: number): void {
  const queue = queues.get(den) ?? { tail: Promise.resolve(), jobs: new Set<Job>() };
  queues.set(den, queue);
  const job: Job = { ...ids, done: Promise.resolve() };
  queue.jobs.add(job);
  job.done = queue.tail.then(async () => {
    const work = run().catch((err) => console.warn("[tasks] ship notes failed:", err instanceof Error ? err.message : String(err)));
    if ((await within(work, jobLimitMs)) === "limit") console.warn(`[tasks] ship notes of ${job.id} are hanging; going on`);
    queue.jobs.delete(job);
  });
  queue.tail = job.done;
}

/** Is a distill queued for this task, or into this feature? */
export const shipPending = (den: string, ...ids: Array<string | undefined>): boolean =>
  [...(queues.get(den)?.jobs ?? [])].some((j) => ids.includes(j.id) || ids.includes(j.featureId));

/** Wait for the distills of or into `id` (default: all), at most `ms`. */
export function waitForShips(den: string, ms: number, signal?: AbortSignal, id?: string) {
  const jobs = [...(queues.get(den)?.jobs ?? [])].filter((j) => !id || j.id === id || j.featureId === id);
  return jobs.length ? within(Promise.all(jobs.map((j) => j.done)), ms, signal) : Promise.resolve("done" as const);
}

/** One body write at a time, so a queued distill does not land between a rollup's or task_update's read and write. `ms` runs from a write's turn; `signal` ends a wait behind an earlier write, which stays queued. */
export function featureWrite<T>(den: string, ms: number, write: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const turn = writes.get(den) ?? Promise.resolve();
  let started = false;
  const run = turn.then(() => {
    started = true;
    return write();
  });
  writes.set(
    den,
    turn.then(() => within(run, ms)),
  );
  if (!signal) return run;
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      if (!started) reject(new Error("the wait was aborted; the write is still queued"));
    };
    // With nothing ahead, the write has started by the time an already aborted signal is looked at.
    if (signal.aborted) setImmediate(abort);
    else signal.addEventListener("abort", abort, { once: true });
    void run.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Pauses before each further try of a failed distill or sweep; after the last, the next start or final pass takes it up. */
const RETRY_MS = [15_000, 60_000, 300_000, 900_000, 3_600_000];
/** A start makes up only recent ships: older ones are history, not a lost distill, and a final pass still reads them. */
const CATCH_UP_MS = 7 * 24 * 3_600_000;
const CATCH_UP_LIMIT = 6;
const CATCH_UP_PAUSE_MS = 60_000;

const why = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The steps of a ship. `memory.workLog: append`: the log is flushed, the item shipped, then distilled into its feature. None fails the caller. */
export function createShipSteps(deps: {
  den: string;
  src: string;
  appendMode: boolean;
  waitMs: number;
  client: WorkClient;
  drain: (workIds: string[]) => Promise<unknown>;
  workStore: () => WorkRecordStore | undefined;
  engine: () => Engine;
  onShipped: (id: string) => void;
  retryMs?: number[];
  catchUpMs?: number;
}) {
  const { den, src, appendMode, waitMs, client, drain, retryMs = RETRY_MS, catchUpMs = CATCH_UP_PAUSE_MS } = deps;
  const timers = new Set<NodeJS.Timeout>();
  let stopped = false;

  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      if (stopped) return;
      const timer = setTimeout(() => {
        timers.delete(timer);
        resolve();
      }, ms);
      timer.unref();
      timers.add(timer);
    });

  /** Run `attempt` now, and after growing pauses again while it says "failed". */
  function keepTrying(attempt: () => Promise<"done" | "failed">, failures = 0): void {
    void attempt().then((how) => {
      const ms = retryMs[failures];
      if (how === "failed" && ms !== undefined) void pause(ms).then(() => keepTrying(attempt, failures + 1));
    });
  }

  function stop(): void {
    stopped = true;
    for (const t of timers) clearTimeout(t);
    timers.clear();
  }

  /** Force-drain one item's pending log observations. */
  async function flushLog(id: string): Promise<void> {
    if (!appendMode) return;
    try {
      await drain([id]);
    } catch (err) {
      console.warn("[tasks] work log flush failed:", why(err));
    }
  }
  /** The store with its body writes in the den's one-at-a-time line. */
  const serial = (store: WorkRecordStore): WorkRecordStore => ({
    get: (x) => store.get(x),
    setRecord: (x, record, opts) => featureWrite(den, waitMs, () => store.setRecord(x, record, opts)),
    appendRecord: (x, lines, opts) => featureWrite(den, waitMs, () => store.appendRecord(x, lines, opts)),
    ...(store.healthy ? { healthy: () => store.healthy!() } : {}),
  });

  /** "failed": worth another try. */
  async function distillTask(id: string, kind: unknown): Promise<"done" | "failed"> {
    if (!appendMode || roleOfWorkKind(String(kind)) !== "unit") return "done";
    const store = deps.workStore();
    if (!store) return "done";
    let r: ShipDistillResult;
    try {
      r = await distillTaskToFeature({ store: serial(store), engine: deps.engine(), taskId: id, src });
    } catch (err) {
      r = { ok: false, reason: why(err) };
    }
    if (r.ok) return "done";
    console.warn("[tasks] ship distill failed:", r.reason);
    return r.permanent ? "done" : "failed";
  }

  /** Boot-time catch-up of this wolf's lost distills, one at a time and only while no ship notes are queued; again when the hub or model was down. */
  function catchUp(sweepClient: SweepClient): void {
    let left = CATCH_UP_LIMIT;
    const since = new Date(Date.now() - CATCH_UP_MS).toISOString();
    const quiet = async () => {
      do await pause(catchUpMs);
      while (queues.get(den)?.jobs.size);
    };
    const run = async () => {
      await quiet();
      const store = deps.workStore();
      if (!store) return "done";
      try {
        const r = await sweepPendingDistills({
          client: sweepClient,
          store: serial(store),
          engine: deps.engine(),
          src,
          since,
          limit: left,
          pace: quiet,
        });
        left -= r.distilled.length + r.failed.length;
        return r.retry && left > 0 ? "failed" : "done";
      } catch (err) {
        console.warn("[tasks] ship catch-up failed:", why(err));
        return "failed";
      }
    };
    keepTrying(run);
  }

  /** Final feature pass: catch-up distills, then one tidy of the feature's Record. Append mode only. */
  async function finalPass(featureId: string, signal?: AbortSignal): Promise<void> {
    if (!appendMode) return;
    const store = deps.workStore();
    if (!store) return;
    try {
      const r = await runFinalPass({ client: client.withTimeout(GRADUATION_TIMEOUT_MS), store: serial(store), engine: deps.engine(), featureId, src, signal });
      if (!r.ok) console.warn("[tasks] final pass failed:", r.reason);
    } catch (err) {
      console.warn("[tasks] final pass failed:", why(err));
    }
  }

  /** Wait for the distills of a task or into a feature; the line to add to the reply when they did not finish. */
  async function waitForNotes(id: string, signal?: AbortSignal): Promise<string | undefined> {
    const how = await waitForShips(den, waitMs, signal, id);
    return how === "done" ? undefined : `Warning: ${NOTES_PENDING.toLowerCase()} (${how === "limit" ? "they are slow" : "the wait was aborted"}).`;
  }

  /**
   * Ship an item and fold it into its feature's ## Outcomes (a failed rollup never blocks the ship). `defer`: the distill goes on the ship
   * queue, after the reply. A feature gets its final pass only once the queued distills are in, else graduation runs it.
   */
  async function ship(id: string, opts: { defer?: boolean; signal?: AbortSignal; warn?: string[] } = {}) {
    await flushLog(id);
    const rollup = (c: Parameters<typeof rollupToParent>[0], taskId: string) => featureWrite(den, waitMs, () => rollupToParent(c, taskId), opts.signal);
    const item = await shipAndRollup(client, id, rollup);
    deps.onShipped(id);
    const featureId = item.partOf as string | undefined;
    if (opts.defer && appendMode && featureId && roleOfWorkKind(String(item.kind)) === "unit")
      // A retry goes to the back of the queue, so it holds no later task up.
      keepTrying(() => new Promise((done) => queueShip(den, { id, featureId }, async () => done(await distillTask(id, item.kind)), 5 * waitMs)));
    else {
      // An unfinished wait: a queued distill is still at it, so neither it nor the final pass runs a second one.
      const warning = await waitForNotes(id, opts.signal);
      if (warning) opts.warn?.push(warning);
      else {
        await distillTask(id, item.kind);
        const limit = AbortSignal.timeout(waitMs);
        if (roleOfWorkKind(String(item.kind)) === "deliverable" && !opts.signal?.aborted)
          await finalPass(id, opts.signal ? AbortSignal.any([opts.signal, limit]) : limit);
      }
    }
    return item;
  }

  /** Move an item to a stage. Archiving is the owner's call: it only flushes and distills, the caller files the request. */
  async function stageItem(id: string, to: string) {
    if (to === "archived") {
      await flushLog(id);
      const item = await client.get(id);
      if (!shipPending(den, id)) await distillTask(id, item.kind);
      return item;
    }
    return client.stage(id, to).finally(() => deps.onShipped(id));
  }

  async function settled(): Promise<void> {
    if ((await waitForShips(den, waitMs)) !== "done") throw new GraduationError("not_ready", `${NOTES_PENDING}. Graduate again in a few minutes.`);
  }

  return { flushLog, distillTask, finalPass, waitForNotes, ship, stageItem, settled, catchUp, stop };
}
