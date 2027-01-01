/** The loop scheduler with a fake clock: when it fires, how it advances, and what it does with a busy or offline wolf (work-wolfpack-lTlf2Is). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Loop } from "@wolfpack/kb-core/work";
import { createLoopRunStore } from "../../ports/loop-runs.js";
import { createLoopScheduler, type DispatchOutcome, type LoopItem } from "./loop-scheduler.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const setup = (over: {
  loop?: Partial<Loop>;
  scheduledFor?: string;
  start: string;
  tz?: string;
  repeat?: string;
  durationMinutes?: number;
  dir?: string;
  noCap?: boolean;
  staleList?: boolean; // the tick's snapshot lacks the scheduledFor that the live item has
  dispatch?: () => Promise<DispatchOutcome>;
}) => {
  const dir = over.dir ?? mkdtempSync(join(tmpdir(), "loops-"));
  if (!over.dir) dirs.push(dir);
  let clock = Date.parse(over.start);
  const item: LoopItem = {
    id: "work-x-1",
    domain: "x",
    assignee: "bear",
    scheduledFor: over.scheduledFor,
    durationMinutes: over.noCap ? undefined : (over.durationMinutes ?? 30),
    loop: { repeat: over.repeat ?? "0 2 * * *", whenBusy: "wait", ifOffline: "skip", enabled: true, lastRun: null, ...over.loop },
  };
  const events: string[] = [];
  const notes: string[] = [];
  const dispatched: string[] = [];
  const finished: string[] = [];
  const scheduleWrites: string[] = [];
  let outcome: DispatchOutcome = { kind: "started", threadId: "t-1" };
  const store = createLoopRunStore(dir);
  const s = createLoopScheduler({
    now: () => clock,
    listLoopItems: () => [over.staleList ? { ...item, scheduledFor: undefined } : item],
    readItem: () => item,
    recordLoopRun: (_id, p) => {
      if (p.nextRunAt) {
        item.scheduledFor = p.nextRunAt;
        scheduleWrites.push(p.nextRunAt);
      }
      if (p.lastRun !== undefined) item.loop = { ...item.loop, lastRun: p.lastRun };
    },
    dispatch: async (_i, run) => {
      dispatched.push(run.runId);
      return over.dispatch ? over.dispatch() : outcome;
    },
    disable: () => {
      item.loop = { ...item.loop, enabled: false };
    },
    timezone: () => over.tz ?? "Europe/London",
    store,
    emit: (type, _i, run) => events.push(`${type}:${run.status}${run.reason ? `:${run.reason}` : ""}`),
    note: (_i, text) => notes.push(text),
    onFinished: (_i, run, extra) => void finished.push(`${run.status}:${run.summary}${extra?.needsYou ? `:needs=${extra.needsYou}` : ""}`),
    log: () => undefined,
  });
  return {
    s,
    item,
    store,
    events,
    notes,
    dispatched,
    finished,
    scheduleWrites,
    setOutcome: (o: DispatchOutcome) => (outcome = o),
    at: (t: string) => (clock = Date.parse(t)),
  };
};

describe("loop scheduler", () => {
  it("fires a due loop once and moves scheduledFor to the next occurrence in the owner's zone", async () => {
    const h = setup({ start: "2027-07-01T01:00:10Z", scheduledFor: "2027-07-01T01:00:00.000Z" }); // 02:00 BST = 01:00Z
    await h.s.tick();
    await h.s.tick();
    expect(h.dispatched).toHaveLength(1);
    expect(h.item.scheduledFor).toBe("2027-07-02T01:00:00.000Z");
    expect(h.store.current(h.item.id)).toMatchObject({ status: "running", threadId: "t-1", wolf: "bear" });
    expect(h.events).toEqual(["loop.run.started:running"]);
  });

  it("seeds the next occurrence of an enabled loop with no scheduledFor without firing, then fires at that slot (work-wolfpack-ENNKLYu)", async () => {
    const h = setup({ start: "2027-07-01T10:00:00Z" }); // 11:00 BST
    await h.s.tick();
    expect(h.item.scheduledFor).toBe("2027-07-02T01:00:00.000Z");
    expect(h.dispatched).toHaveLength(0);
    h.at("2027-07-02T01:00:05Z");
    await h.s.tick();
    expect(h.dispatched).toHaveLength(1);
    expect(h.item.scheduledFor).toBe("2027-07-03T01:00:00.000Z");
  });

  it("does not seed a disabled loop", async () => {
    const h = setup({ start: "2027-07-01T10:00:00Z", loop: { enabled: false } });
    await h.s.tick();
    expect(h.item.scheduledFor).toBeUndefined();
    expect(h.scheduleWrites).toHaveLength(0);
  });

  it("closes a leftover waiting run past its drop time and seeds in the same tick, without starting a new run", async () => {
    const h = setup({ start: "2027-07-01T10:00:00Z" });
    await h.store.put(h.item.id, { runId: "r-old", wolf: "bear", status: "waiting", reason: "busy", dropsAt: "2027-07-01T09:00:00.000Z" });
    await h.s.tick();
    expect(h.finished).toEqual(["skipped:wolf busy until the drop time"]);
    expect(h.dispatched).toHaveLength(0);
    expect(h.item.scheduledFor).toBe("2027-07-02T01:00:00.000Z");
  });

  it("leaves an enabled loop with no scheduledFor and no future occurrence alone", async () => {
    const h = setup({ start: "2027-07-02T00:00:00Z", repeat: "2027-07-01T01:00:00Z" });
    await h.s.tick();
    expect(h.scheduleWrites).toHaveLength(0);
    expect(h.item.scheduledFor).toBeUndefined();
    expect(h.item.loop.enabled).toBe(true);
    expect(h.dispatched).toHaveLength(0);
  });

  it("does not overwrite a scheduledFor the owner set after the tick's snapshot", async () => {
    const h = setup({ start: "2027-07-01T10:00:00Z", staleList: true });
    h.item.scheduledFor = "2027-07-05T01:00:00.000Z";
    await h.s.tick();
    expect(h.scheduleWrites).toHaveLength(0);
    expect(h.item.scheduledFor).toBe("2027-07-05T01:00:00.000Z");
  });

  it("re-anchors scheduledFor when the owner edits the cron to fire sooner, then fires on the new schedule", async () => {
    // The e2e sequence: scheduledFor was parked far ahead; the loop is then PATCHed to every minute (the PATCH does not touch scheduledFor).
    const h = setup({ start: "2027-07-01T10:00:20Z", scheduledFor: "2099-01-01T04:00:00.000Z", repeat: "* * * * *" });
    await h.s.tick();
    expect(h.dispatched).toHaveLength(0);
    expect(h.item.scheduledFor).toBe("2027-07-01T10:01:00.000Z");
    h.at("2027-07-01T10:01:05Z");
    await h.s.tick();
    expect(h.dispatched).toHaveLength(1);
    expect(h.item.scheduledFor).toBe("2027-07-01T10:02:00.000Z");
    const writesAfterFire = h.scheduleWrites.length;
    h.at("2027-07-01T10:01:10Z");
    await h.s.tick();
    expect(h.scheduleWrites).toHaveLength(writesAfterFire);
    expect(h.item.scheduledFor).toBe("2027-07-01T10:02:00.000Z");
  });

  it("fires 0 2 * * * once on the London spring-forward day, where 02:00 does not exist", async () => {
    const h = setup({ start: "2027-03-27T02:00:05Z", scheduledFor: "2027-03-27T02:00:00.000Z" });
    await h.s.tick();
    expect(h.item.scheduledFor).toBe("2027-03-28T01:00:00.000Z"); // 03:00 BST, the first valid time after the gap
    await h.s.onResult(h.item.id, h.store.current(h.item.id)!.runId, { status: "ok", summary: "done" });
    h.at("2027-03-28T01:00:05Z");
    await h.s.tick();
    expect(h.dispatched).toHaveLength(2);
    expect(h.item.scheduledFor).toBe("2027-03-29T01:00:00.000Z");
  });

  it("waits while the wolf is busy, then starts the same run when it frees up", async () => {
    const h = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z" });
    h.setOutcome({ kind: "busy" });
    await h.s.tick();
    const waiting = h.store.current(h.item.id)!;
    expect(waiting).toMatchObject({ status: "waiting", reason: "busy", dropsAt: "2027-07-02T01:00:00.000Z" });
    h.at("2027-07-01T01:00:20Z");
    await h.s.tick();
    expect(h.store.current(h.item.id)!.status).toBe("waiting");
    h.setOutcome({ kind: "started", threadId: "t-9" });
    h.at("2027-07-01T01:00:35Z");
    await h.s.tick();
    expect(h.store.current(h.item.id)).toMatchObject({ runId: waiting.runId, status: "running", threadId: "t-9" });
    expect(h.events).toEqual(["loop.run.waiting:waiting:busy", "loop.run.started:running"]);
  });

  it("drops a waiting run at dropAfterMinutes and records it as skipped", async () => {
    const h = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z", loop: { dropAfterMinutes: 10 } });
    h.setOutcome({ kind: "busy" });
    await h.s.tick();
    h.at("2027-07-01T01:10:01Z");
    await h.s.tick();
    expect(h.store.current(h.item.id)).toBeUndefined();
    expect(h.store.list(h.item.id)[0]).toMatchObject({ status: "skipped", reason: "busy" });
    expect(h.item.loop.lastRun).toMatchObject({ status: "skipped" });
    expect(h.dispatched).toHaveLength(1);
  });

  it("never runs two runs of one loop at once: an occurrence during a run is skipped", async () => {
    const h = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z", repeat: "*/5 * * * *", durationMinutes: 60 });
    await h.s.tick();
    h.at("2027-07-01T01:05:05Z");
    await h.s.tick();
    expect(h.dispatched).toHaveLength(1);
    expect(h.store.list(h.item.id)[0]).toMatchObject({ status: "skipped", reason: "busy" });
    expect(h.item.scheduledFor).toBe("2027-07-01T01:10:00.000Z");
  });

  it("does not catch up an occurrence missed while the hub was down: a Record line, then the next occurrence", async () => {
    const h = setup({ start: "2027-07-01T09:00:00Z", scheduledFor: "2027-07-01T01:00:00.000Z" });
    await h.s.tick();
    expect(h.dispatched).toHaveLength(0);
    expect(h.notes).toHaveLength(1);
    expect(h.item.scheduledFor).toBe("2027-07-02T01:00:00.000Z");
  });

  it("skips an occurrence when the machine is offline and ifOffline is skip, retries when it is retry", async () => {
    const skip = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z" });
    skip.setOutcome({ kind: "offline" });
    await skip.s.tick();
    expect(skip.store.list(skip.item.id)[0]).toMatchObject({ status: "skipped", reason: "offline" });
    const retry = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z", loop: { ifOffline: "retry" } });
    retry.setOutcome({ kind: "offline" });
    await retry.s.tick();
    expect(retry.store.current(retry.item.id)).toMatchObject({ status: "waiting", reason: "offline" });
    retry.setOutcome({ kind: "started", threadId: "t-2" });
    retry.at("2027-07-01T01:00:25Z");
    await retry.s.tick();
    expect(retry.store.current(retry.item.id)!.status).toBe("running");
  });

  it("fails a run that never reports at its time cap plus two minutes, and takes the wolf's result before that", async () => {
    const h = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z", durationMinutes: 30 });
    await h.s.tick();
    h.at("2027-07-01T01:31:00Z");
    await h.s.tick();
    expect(h.store.current(h.item.id)?.status).toBe("running");
    h.at("2027-07-01T01:33:10Z");
    await h.s.tick();
    expect(h.store.list(h.item.id)[0]).toMatchObject({ status: "failed", summary: "no result" });
    const ok = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z" });
    await ok.s.tick();
    expect(await ok.s.onResult(ok.item.id, ok.store.current(ok.item.id)!.runId, { status: "ok", summary: "3 PRs" })).toBe(true);
    expect(ok.item.loop.lastRun).toMatchObject({ status: "ok", summary: "3 PRs" });
  });

  it("marks a run failed when the dispatch times out, and does not retry it", async () => {
    const h = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z" });
    h.setOutcome({ kind: "timeout" });
    await h.s.tick();
    h.at("2027-07-01T01:00:35Z");
    await h.s.tick();
    expect(h.dispatched).toHaveLength(1);
    expect(h.store.list(h.item.id)[0]!.status).toBe("failed");
  });

  it("fails a run left running over a restart after the default 60 min cap when the item has no durationMinutes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loops-"));
    dirs.push(dir);
    const before = setup({ dir, noCap: true, start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z" });
    await before.s.tick(); // run starts, then the hub "restarts": a fresh scheduler over the same dir
    const after = setup({ dir, noCap: true, start: "2027-07-01T01:03:00Z", scheduledFor: "2027-07-02T01:00:00.000Z" });
    await after.s.tick();
    expect(after.store.current(after.item.id)?.status).toBe("running"); // not failed after 2 min
    after.at("2027-07-01T02:03:10Z");
    await after.s.tick();
    expect(after.store.list(after.item.id)[0]).toMatchObject({ status: "failed", summary: "no result" });
  });

  it("fires a one-shot cron once, switches the loop off and writes a single Record line", async () => {
    const h = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z", repeat: "2027-07-01T01:00:00Z" });
    await h.s.tick();
    await h.s.onResult(h.item.id, h.store.current(h.item.id)!.runId, { status: "ok", summary: "done" });
    h.at("2027-07-01T01:01:00Z");
    await h.s.tick();
    await h.s.tick();
    expect(h.dispatched).toHaveLength(1);
    expect(h.item.loop.enabled).toBe(false);
    expect(h.notes).toHaveLength(1);
  });

  it("keeps retrying a one-shot whose wolf is busy, and switches it off only once the run starts", async () => {
    const h = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z", repeat: "2027-07-01T01:00:00Z" });
    h.setOutcome({ kind: "busy" });
    await h.s.tick();
    expect(h.item.loop.enabled).toBe(true);
    h.setOutcome({ kind: "started", threadId: "t-2" });
    h.at("2027-07-01T01:00:25Z");
    await h.s.tick();
    expect(h.store.current(h.item.id)).toMatchObject({ status: "running", threadId: "t-2" });
    expect(h.item.loop.enabled).toBe(false);
    expect(h.dispatched).toHaveLength(2);
    expect(h.notes).toHaveLength(1);
  });

  it("does not fire a one-shot that was missed while the hub was down, and switches it off", async () => {
    const h = setup({ start: "2027-07-01T09:00:00Z", scheduledFor: "2027-07-01T01:00:00.000Z", repeat: "2027-07-01T01:00:00Z" });
    await h.s.tick();
    expect(h.dispatched).toHaveLength(0);
    expect(h.item.loop.enabled).toBe(false);
  });

  it("accepts the wolf's result that arrives before the dispatch reply, and does not reopen the run", async () => {
    let release!: (o: DispatchOutcome) => void;
    const h = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z", dispatch: () => new Promise((r) => (release = r)) });
    const ticking = h.s.tick();
    await new Promise((r) => setTimeout(r, 0));
    const run = h.store.current(h.item.id)!;
    expect(run).toMatchObject({ status: "running" });
    expect(run.threadId).toBeUndefined();
    expect(await h.s.onResult(h.item.id, run.runId, { status: "ok", summary: "fast" })).toBe(true);
    release({ kind: "started", threadId: "t-1" });
    await ticking;
    expect(h.store.list(h.item.id)[0]).toMatchObject({ status: "ok", summary: "fast" });
    expect(h.store.current(h.item.id)).toBeUndefined();
  });

  it("skips a tick while the previous one is still running, and lateness counts from the tick's start", async () => {
    let release!: (o: DispatchOutcome) => void;
    const h = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z", dispatch: () => new Promise((r) => (release = r)) });
    const first = h.s.tick();
    await new Promise((r) => setTimeout(r, 0));
    h.at("2027-07-01T01:10:00Z"); // the dispatch is slow: ten minutes pass inside the tick
    await h.s.tick(); // overlapping tick is a no-op
    release({ kind: "started", threadId: "t-1" });
    await first;
    expect(h.dispatched).toHaveLength(1);
    expect(h.notes).toHaveLength(0); // not reported as missed
  });

  it("drops a waiting run at a fallback of 24 h when there is no dropAfterMinutes and no next occurrence", async () => {
    const h = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z", repeat: "2027-07-01T01:00:00Z" });
    h.setOutcome({ kind: "busy" });
    await h.s.tick();
    expect(h.store.current(h.item.id)).toMatchObject({ status: "waiting", dropsAt: "2027-07-02T01:00:00.000Z" });
  });

  it("an occurrence skipped for overlap does not overwrite the item's lastRun", async () => {
    const h = setup({ start: "2027-07-01T01:00:05Z", scheduledFor: "2027-07-01T01:00:00.000Z", repeat: "*/5 * * * *", durationMinutes: 60 });
    h.item.loop = { ...h.item.loop, lastRun: { at: "2027-06-30T01:00:00.000Z", status: "ok", summary: "real" } };
    await h.s.tick();
    h.at("2027-07-01T01:05:05Z");
    await h.s.tick();
    expect(h.store.list(h.item.id)[0]).toMatchObject({ status: "skipped" });
    expect(h.item.loop.lastRun).toMatchObject({ status: "ok", summary: "real" });
  });

  it("reports every finished run once, with the wolf's needs-you passed through, and a missed occurrence only as its own note", async () => {
    const h = setup({ start: "2027-07-01T01:00:10Z", scheduledFor: "2027-07-01T01:00:00.000Z" });
    await h.s.tick();
    const run = h.store.current("work-x-1")!;
    await h.s.onResult("work-x-1", run.runId, { status: "ok", summary: "done", needsYou: "approve the PR" });
    expect(h.finished).toEqual(["ok:done:needs=approve the PR"]);
    h.setOutcome({ kind: "offline" });
    h.at("2027-07-02T01:00:10Z");
    await h.s.tick();
    expect(h.finished).toEqual(["ok:done:needs=approve the PR", "skipped:wolf offline"]);
    h.at("2027-07-04T01:00:10Z"); // hub was down over 07-03
    await h.s.tick();
    expect(h.notes).toHaveLength(1);
    expect(h.finished).toHaveLength(2);
  });

  const large = { provider: "acme", id: "large-1" };
  const small = { provider: "acme", id: "small-1" };
  const due = { start: "2027-07-01T01:00:10Z", scheduledFor: "2027-07-01T01:00:00.000Z" };
  const started = (extra: object) => async (): Promise<DispatchOutcome> => ({ kind: "started", threadId: "t-1", ...extra });
  const runIdOf = (h: ReturnType<typeof setup>) => h.dispatched[0]!;

  it("stores the model the run started on, and keeps it when the result carries none", async () => {
    const h = setup({ ...due, dispatch: started({ model: small, fallbackFrom: large }) });
    await h.s.tick();
    expect(h.store.current(h.item.id)).toMatchObject({ model: small, fallbackFrom: large });
    await h.s.onResult(h.item.id, runIdOf(h), { status: "failed", summary: "wolf restarted" });
    expect(h.store.list(h.item.id)[0]).toMatchObject({ status: "failed", model: small, fallbackFrom: large });
  });

  it("replaces the started model and fallback as a pair with the result's", async () => {
    const h = setup({ ...due, dispatch: started({ model: small, fallbackFrom: large }) });
    await h.s.tick();
    await h.s.onResult(h.item.id, runIdOf(h), { status: "ok", summary: "done", model: large });
    const run = h.store.list(h.item.id)[0]!;
    expect(run.model).toEqual(large);
    expect(run.fallbackFrom).toBeUndefined();
  });

  it("records the model of a result that arrives before the started reply", async () => {
    let reply!: (o: DispatchOutcome) => void;
    const h = setup({ ...due, dispatch: () => new Promise<DispatchOutcome>((r) => (reply = r)) });
    const ticking = h.s.tick();
    await new Promise((r) => setImmediate(r));
    while (!reply) await new Promise((r) => setTimeout(r, 5));
    await h.s.onResult(h.item.id, runIdOf(h), { status: "ok", summary: "done", model: small, fallbackFrom: large });
    reply({ kind: "started", threadId: "t-1", model: large });
    await ticking;
    expect(h.store.list(h.item.id)[0]).toMatchObject({ status: "ok", model: small, fallbackFrom: large });
  });
});
