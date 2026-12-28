/**
 * Hub loop scheduler (work-wolfpack-lTlf2Is). A timer ticks; each enabled loop whose `scheduledFor` is due gets one run, started on the
 * assignee wolf's machine through `dispatch` (the `loop.run` command). The next `scheduledFor` is computed from the cron in the owner's
 * time zone and written BEFORE the dispatch, so a crash never fires twice. One run per loop at a time: an occurrence that comes while a
 * run is running or waiting is recorded as skipped. A waiting run (wolf busy, machine offline with `retry`) is retried on every tick and
 * dropped at `dropAfterMinutes` or the next occurrence, whichever is first. A hub that was down over an occurrence does not catch up:
 * it writes a Record line and moves on. A running run with no result is failed at startedAt + the time cap + 2 minutes, never retried;
 * a dispatch that times out is failed too (its outcome is unknown).
 */
import { randomUUID } from "node:crypto";
import { Cron } from "croner";
import type { Loop } from "@wolfpack/kb-core/work";
import type { LoopRun, LoopRunResultBody } from "@wolfpack/protocol";
import type { LoopRunStore } from "../../ports/loop-runs.js";

export interface LoopItem {
  id: string;
  domain: string;
  assignee: string | null;
  scheduledFor?: string;
  durationMinutes?: number;
  loop: Loop;
}

export type DispatchOutcome =
  | { kind: "started"; threadId: string; model?: LoopRun["model"]; fallbackFrom?: LoopRun["model"] }
  | { kind: "busy" }
  | { kind: "already_running" }
  | { kind: "offline" } // not connected, or workerd too old for loop.run
  | { kind: "unavailable"; reason: string }
  | { kind: "timeout" };

type LoopEventType = "loop.run.started" | "loop.run.waiting" | "loop.run.finished";

export interface LoopSchedulerOptions {
  now: () => number;
  listLoopItems: () => LoopItem[];
  readItem: (id: string) => LoopItem | undefined;
  recordLoopRun: (id: string, patch: { lastRun?: Loop["lastRun"]; nextRunAt?: string }) => void | Promise<void>;
  /** Ask the wolf's machine to start the run. Must not throw for a refusal; a throw counts as a failed run. */
  dispatch: (item: LoopItem, run: LoopRun) => Promise<DispatchOutcome>;
  timezone: () => string;
  store: LoopRunStore;
  emit: (type: LoopEventType, item: LoopItem, run: LoopRun) => void;
  /** A Record line on the item (missed occurrences). */
  note: (item: LoopItem, text: string) => void | Promise<void>;
  /** Switch the loop off (system path): its cron has no next occurrence. */
  disable: (item: LoopItem) => void | Promise<void>;
  /** A run finished (ok, failed or skipped): the Record line and needs-you bookkeeping. Never throws into the scheduler. */
  onFinished?: (item: LoopItem, run: LoopRun, extra?: { needsYou?: string }) => void | Promise<void>;
  tickMs?: number;
  log?: (m: string) => void;
}

export interface LoopScheduler {
  tick(): Promise<void>;
  start(): void;
  /** Stops the timer; resolves once a tick in flight has finished. */
  stop(): Promise<void>;
  /** Start a run now (owner's Run now); the schedule is unchanged. */
  runNow(id: string): Promise<{ run: LoopRun } | { error: "not_found" | "not_a_loop" | "already_running" }>;
  /** The wolf's result for a run. `false`: no such running run. */
  onResult(id: string, runId: string, result: LoopRunResultBody): Promise<boolean>;
}

const MINUTE = 60_000;
/** An occurrence more than this late (hub down, long pause) is a missed one, not fired. */
const MISSED_AFTER_MS = 2 * MINUTE;
const NO_RESULT_GRACE_MS = 2 * MINUTE;
/** Time cap assumed for a running run whose item has no durationMinutes (enabled loops must have one; this is the safety net's default). */
const DEFAULT_CAP_MINUTES = 60;
/** A waiting run with neither dropAfterMinutes nor a next occurrence is dropped this long after its occurrence. */
const WAIT_FALLBACK_MS = 24 * 60 * MINUTE;
const DEFAULT_TICK_MS = 15_000;

/** The time cap of a run of this loop, in minutes. */
export const capMinutes = (item: { durationMinutes?: number | null }): number => item.durationMinutes ?? DEFAULT_CAP_MINUTES;

const iso = (ms: number) => new Date(ms).toISOString();
const clip = (s: string) => (s.length > 140 ? `${s.slice(0, 139)}…` : s);

/** The first occurrence of `cron` strictly after `fromMs` in `tz`, as epoch ms; undefined when it never fires again. */
export function nextOccurrence(cron: string, tz: string, fromMs: number): number | undefined {
  const next = new Cron(cron.trim(), { timezone: tz, paused: true }).nextRun(new Date(fromMs));
  return next ? next.getTime() : undefined;
}

export function createLoopScheduler(o: LoopSchedulerOptions): LoopScheduler {
  const tickMs = o.tickMs ?? DEFAULT_TICK_MS;
  const log = o.log ?? ((m: string) => console.log(m));
  const busy = new Set<string>(); // loops with a dispatch or a tick step in flight: one run per loop
  let timer: ReturnType<typeof setInterval> | undefined;
  let ticking = false;
  let inFlight: Promise<void> = Promise.resolve();

  const lastRunOf = (run: LoopRun, at: number): Loop["lastRun"] => ({
    at: iso(at),
    status: run.status === "ok" || run.status === "failed" ? run.status : "skipped",
    summary: clip(run.summary ?? ""),
  });
  /** Close a run: store it, record lastRun on the item, announce. */
  const finish = async (
    item: LoopItem,
    run: LoopRun,
    status: "ok" | "failed" | "skipped",
    summary: string,
    extra: Partial<LoopRun> = {},
    recordLast = true,
    needsYou?: string,
  ): Promise<LoopRun> => {
    const at = o.now();
    const done: LoopRun = { ...run, ...extra, status, summary: clip(summary), endedAt: iso(at) };
    delete done.dropsAt;
    await o.store.put(item.id, done);
    if (recordLast)
      try {
        await o.recordLoopRun(item.id, { lastRun: lastRunOf(done, at) });
      } catch (e) {
        log(`hubd: loops: could not record the last run of ${item.id}: ${(e as Error).message}`);
      }
    o.emit("loop.run.finished", item, done);
    try {
      await o.onFinished?.(item, done, needsYou ? { needsYou } : undefined);
    } catch (e) {
      log(`hubd: loops: could not follow up the run of ${item.id}: ${(e as Error).message}`);
    }
    return done;
  };
  const nextAfter = (item: LoopItem, tz: string, fromMs: number): number | undefined => nextOccurrence(item.loop.repeat, tz, fromMs);

  /** Offer the run to the wolf and settle its state. The run is stored as running BEFORE the dispatch, so a result that beats the reply is accepted. */
  const attempt = async (item: LoopItem, run: LoopRun, fireAt: number, tz: string): Promise<void> => {
    const first = run.reason === undefined; // a fresh run has no reason yet; a retry already has one
    const running: LoopRun = { ...run, status: "running", startedAt: iso(o.now()) };
    delete running.reason;
    delete running.dropsAt;
    // put() updates the in-memory run synchronously, so the dispatch need not wait for the file write (writes stay ordered per loop).
    const persisted = o.store.put(item.id, running);
    let out: DispatchOutcome;
    try {
      const dispatched = o.dispatch(item, running);
      await persisted;
      out = await dispatched;
    } catch (e) {
      if (isRunning(item, running)) await finish(item, running, "failed", `dispatch failed: ${(e as Error).message}`);
      return;
    }
    if (!isRunning(item, running)) return; // the result (or the safety net) already closed it
    const now = o.now();
    const wait = async (reason: "busy" | "offline") => {
      const next = nextAfter(item, tz, now);
      const caps = [next, item.loop.dropAfterMinutes !== undefined ? fireAt + item.loop.dropAfterMinutes * MINUTE : undefined].filter(
        (x): x is number => x !== undefined,
      );
      const dropsAt = run.dropsAt ?? iso(caps.length ? Math.min(...caps) : fireAt + WAIT_FALLBACK_MS);
      const waiting: LoopRun = { ...run, status: "waiting", reason, dropsAt };
      await o.store.put(item.id, waiting);
      if (first) o.emit("loop.run.waiting", item, waiting);
    };
    switch (out.kind) {
      case "started": {
        const { threadId, model, fallbackFrom } = out;
        const started: LoopRun = { ...running, threadId, ...(model ? { model } : {}), ...(fallbackFrom ? { fallbackFrom } : {}) };
        await o.store.put(item.id, started);
        o.emit("loop.run.started", item, started);
        return;
      }
      case "busy":
        return wait("busy");
      case "already_running":
        await finish(item, running, "skipped", "the wolf already has a run of this loop", { reason: "busy" });
        return;
      case "offline":
      case "unavailable":
        if (item.loop.ifOffline === "retry") return wait("offline");
        await finish(item, running, "skipped", "wolf offline", { reason: "offline" });
        return;
      case "timeout":
        await finish(item, running, "failed", "no answer from the wolf's machine; the run may have started");
        return;
    }
  };
  const isRunning = (item: LoopItem, run: LoopRun) => {
    const cur = o.store.current(item.id);
    return cur?.runId === run.runId && cur.status === "running";
  };

  const newRun = (item: LoopItem): LoopRun => ({ runId: `r-${randomUUID().slice(0, 12)}`, wolf: item.assignee ?? "", status: "waiting" });

  const step = async (item: LoopItem, tz: string, tickAt: number): Promise<void> => {
    const now = o.now();
    let cur = o.store.current(item.id);
    let handled = false; // a waiting run was retried or closed in this step
    if (cur?.status === "running") {
      // Also covers a run left `running` over a hub restart: its result may never come.
      const cap = capMinutes(item);
      const startedAt = cur.startedAt ? Date.parse(cur.startedAt) : now;
      if (now >= startedAt + cap * MINUTE + NO_RESULT_GRACE_MS) {
        await finish(item, cur, "failed", "no result");
        cur = undefined;
      }
    } else if (cur?.status === "waiting") {
      if (cur.dropsAt && now >= Date.parse(cur.dropsAt)) {
        await finish(item, cur, "skipped", cur.reason === "offline" ? "wolf offline until the drop time" : "wolf busy until the drop time", {});
        cur = undefined;
        handled = true;
      } else if (!item.loop.enabled) {
        await finish(item, cur, "skipped", "loop disabled while waiting");
        cur = undefined;
      } else {
        await attempt(item, cur, cur.dropsAt ? Date.parse(cur.dropsAt) : now, tz);
        cur = o.store.current(item.id);
        handled = true;
      }
    }
    if (!item.loop.enabled) return;
    if (!item.scheduledFor) {
      // No first slot yet (a loop enabled without one, or stuck that way): seed the next occurrence after now. This branch never fires,
      // so `handled` and `cur` (a waiting run was already retried or closed above) don't matter here. With no future occurrence the loop is left as is.
      const first = nextAfter(item, tz, tickAt);
      // The owner may have set a slot since this tick's snapshot: re-read and never overwrite it.
      if (first !== undefined && !o.readItem(item.id)?.scheduledFor) await o.recordLoopRun(item.id, { nextRunAt: iso(first) });
      return;
    }
    const due = Date.parse(item.scheduledFor);
    if (!(due <= tickAt)) {
      // The owner's edit of repeat/enabled does not move scheduledFor: a cron that now fires before the stored time re-anchors it.
      // (Same snapshot race as the seed below, but this write only moves the slot earlier, so it is left unguarded.)
      const sooner = nextAfter(item, tz, tickAt);
      if (sooner !== undefined && sooner < due) await o.recordLoopRun(item.id, { nextRunAt: iso(sooner) });
      return;
    }
    const next = nextAfter(item, tz, tickAt);
    if (next === undefined && next === nextAfter(item, tz, due) && (handled || cur)) {
      // A one-shot whose single occurrence already has its run (waiting or just settled): never fire it again; switch it off once settled.
      await settleOneShot(item);
      return;
    }
    if (tickAt - due > MISSED_AFTER_MS) {
      // The hub was down (or stalled) over this occurrence: no catch-up, one Record line, move on.
      await o.note(item, `Loop run due ${item.scheduledFor} was missed (hub not running); no catch-up, next at ${next ? iso(next) : "never"}.`);
      if (next !== undefined) await o.recordLoopRun(item.id, { nextRunAt: iso(next) });
      else await o.disable(item);
      return;
    }
    // Advance first: a crash after this point never fires the occurrence twice. With no next occurrence, switch the loop off
    // instead (one Record line), so a one-shot cron fires once and never again.
    if (next !== undefined) await o.recordLoopRun(item.id, { nextRunAt: iso(next) });
    const run = newRun(item);
    if (cur) {
      // An overlapped occurrence is recorded as a skipped run, but the item's lastRun stays the real last result.
      await finish(
        item,
        { ...run, wolf: cur.wolf },
        "skipped",
        "the previous run is still " + (cur.status === "running" ? "running" : "waiting"),
        { reason: "busy", startedAt: iso(now) },
        false,
      );
      return;
    }
    if (!item.assignee || item.assignee === "owner") {
      await finish(item, run, "skipped", "the loop has no wolf assignee", { reason: "offline" });
      if (next === undefined) await settleOneShot(item);
      return;
    }
    // The occurrence time is the start of the drop window.
    await attempt(item, { ...run, wolf: item.assignee }, due, tz);
    if (next === undefined) await settleOneShot(item);
  };
  /** A one-shot is switched off only once its run has settled: a waiting run must still be retried while the loop is enabled. */
  const settleOneShot = async (item: LoopItem): Promise<void> => {
    if (!item.loop.enabled || o.store.current(item.id)?.status === "waiting") return;
    await o.disable(item);
    await o.note(item, `Loop "${item.loop.repeat}" has no next occurrence; switched off after this run.`);
  };

  const tickOnce = async (): Promise<void> => {
    ticking = true;
    try {
      const tickAt = o.now();
      const tz = o.timezone();
      await Promise.allSettled(
        o.listLoopItems().map(async (item) => {
          if (busy.has(item.id)) return;
          busy.add(item.id);
          try {
            await step(item, tz, tickAt);
          } catch (e) {
            log(`hubd: loops: ${item.id}: ${(e as Error).message}`);
          } finally {
            busy.delete(item.id);
          }
        }),
      );
    } finally {
      ticking = false;
    }
  };

  const tick = (): Promise<void> => {
    if (ticking) return Promise.resolve(); // a slow previous tick is still running: skip this one
    return (inFlight = tickOnce());
  };

  return {
    tick,
    start() {
      if (timer) return;
      timer = setInterval(() => void tick(), tickMs);
      timer.unref();
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      await inFlight.catch(() => undefined);
    },
    async runNow(id) {
      const item = o.readItem(id);
      if (!item) return { error: "not_found" };
      if (!item.assignee || item.assignee === "owner") return { error: "not_a_loop" };
      if (busy.has(id) || o.store.current(id)) return { error: "already_running" };
      busy.add(id);
      try {
        const run: LoopRun = { ...newRun(item), wolf: item.assignee };
        await attempt(item, run, o.now(), o.timezone());
        return { run: o.store.list(id, 1)[0] ?? run };
      } finally {
        busy.delete(id);
      }
    },
    async onResult(id, runId, result) {
      const cur = o.store.current(id);
      const item = o.readItem(id);
      if (!cur || cur.runId !== runId || cur.status !== "running" || !item) return false; // running with or without a threadId
      // A result that names its model replaces the started pair as a unit; one without (older wolf, restart report) leaves it.
      const ran = result.model ? { model: result.model, fallbackFrom: result.fallbackFrom } : {};
      await finish(item, cur, result.status, result.summary, ran, true, result.status === "ok" ? result.needsYou : undefined);
      return true;
    },
  };
}
