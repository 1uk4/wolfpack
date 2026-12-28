/** LoopThreads' run lifecycle with fake collaborators: start-failure cleanup, the cap timer, a close that throws, background recovery. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { V1ClientError } from "@wolfpack/client";
import type { LoopRunResultBody } from "@wolfpack/protocol";
import type { ThreadRuntime } from "../threads/thread.js";
import { loadThreads, saveThread, type SavedThread } from "../threads/threads.js";
import { LoopThreads } from "./loop-thread.js";

const ID = "work-wolfpack-loop0001";
let den: string;
beforeEach(() => {
  vi.useFakeTimers();
  den = mkdtempSync(join(tmpdir(), "loop-life-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(den, { recursive: true, force: true });
});

function fakeThread(o: { submitFails?: boolean } = {}) {
  let cb: ((ev: { type: string; reason?: string }) => void) | undefined;
  const t = {
    isRunning: true,
    hasQueuedInput: false,
    attach: async () => {},
    close: async () => {},
    abort: async () => {
      t.isRunning = false;
    },
    status: () => "busy",
    lastAssistantText: () => "SUMMARY: ok",
    reviewView: () => ({ openAsks: [] as string[] }),
    observe: (f: typeof cb) => {
      cb = f;
      return () => {
        cb = undefined;
      };
    },
    submits: 0,
    refreshes: 0,
    refreshFails: [] as number[],
    onRefresh: undefined as undefined | ((n: number) => Promise<void>),
    refreshModel: async () => {
      const n = ++t.refreshes;
      if (t.refreshFails.includes(n)) throw new Error("configure refused");
      await t.onRefresh?.(n);
    },
    detail: () => ({ messages: [] }),
    submit: async () => {
      t.submits++;
      t.isRunning = true;
      if (o.submitFails) throw new Error("engine refused");
    },
    end: (reason: string) => {
      t.isRunning = false;
      cb?.({ type: "turn-end", reason });
    },
    observing: () => cb !== undefined,
  };
  return t;
}

type Pick = { provider: string; id: string };
const PICK: Pick = { provider: "p", id: "picked" };
const DEFAULT: Pick = { provider: "p", id: "main" };

function make(
  o: {
    threads?: Array<ReturnType<typeof fakeThread>>;
    minutes?: number;
    close?: () => void;
    failReport?: boolean;
    pick?: Pick;
    send?: (body: LoopRunResultBody) => void;
  } = {},
) {
  const reports: Array<{ runId: string; body: LoopRunResultBody }> = [];
  const queue = [...(o.threads ?? [fakeThread()])];
  const threads = new Map<string, ThreadRuntime>();
  const errors: unknown[] = [];
  const loops = new LoopThreads({
    name: "w",
    opts: { den, conversations: { create: async () => ({ id: "1" }), setTier: async () => {} }, onError: (e: unknown) => errors.push(e) } as never,
    threads,
    homeId: "w/home",
    registry: { makeThread: () => queue.shift() as never } as never,
    focusStore: { bindFeature: () => {}, unbind: () => {} } as never,
    emit: () => {},
    close: o.close ?? (() => {}),
    ...(o.pick ? { effectiveModel: (_t: unknown, stored: Pick | null) => ({ effective: stored ?? DEFAULT, fallback: false }) } : {}),
    readItem: async () => ({
      title: "T",
      domain: "wolfpack",
      prompt: "p",
      durationMinutes: o.minutes ?? 60,
      ...(o.pick ? { model: o.pick } : {}),
    }),
    report: async (_w, runId, body) => {
      if (o.failReport) throw new Error("hub down");
      o.send?.(body);
      reports.push({ runId, body });
    },
  });
  return { loops, reports, errors };
}
const start = (l: LoopThreads, runId: string) => l.start({ workId: ID, runId, whenBusy: "parallel" });

describe("loop run lifecycle", () => {
  it("a start that fails after the cap timer is set leaves no timer, no saved thread and no hub report, and a later run starts", async () => {
    const bad = fakeThread({ submitFails: true });
    const { loops, reports } = make({ threads: [bad, fakeThread()] });
    expect(await start(loops, "r1")).toMatchObject({ status: "unavailable", reason: "engine refused" });
    expect(bad.observing()).toBe(false);
    expect(loadThreads(den)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(await start(loops, "r2")).toMatchObject({ status: "started" });
    await vi.advanceTimersByTimeAsync(61 * 60_000); // r1's cap would have fired here and evicted r2
    expect(reports.map((r) => r.runId)).toEqual(["r2"]);
  });

  it("a finished run's cap timer cannot fire for it again after a newer run of the same loop started", async () => {
    const first = fakeThread();
    const { loops, reports } = make({ threads: [first, fakeThread()] });
    await start(loops, "r1");
    first.end("complete");
    await vi.advanceTimersByTimeAsync(0);
    expect(await start(loops, "r2")).toMatchObject({ status: "started" });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(await start(loops, "r3")).toEqual({ status: "already_running" });
    expect(reports.map((r) => r.runId)).toEqual(["r1"]);
  });

  it("ends ok when the queue record for input the run already read arrives after the turn's end, or never", async () => {
    const late = fakeThread();
    const never = fakeThread();
    const { loops, reports } = make({ threads: [late, never], minutes: 1 });
    for (const [t, runId] of [
      [late, "r1"],
      [never, "r2"],
    ] as const) {
      await start(loops, runId);
      t.isRunning = false;
      t.hasQueuedInput = true;
      t.end("complete");
      if (t === late) t.hasQueuedInput = false;
      await vi.advanceTimersByTimeAsync(2 * 60_000);
    }
    expect(reports.map((r) => [r.runId, r.body.status])).toEqual([
      ["r1", "ok"],
      ["r2", "ok"],
    ]);
  });

  it("still reports the result when closing the thread throws", async () => {
    const t = fakeThread();
    const { loops, reports, errors } = make({
      threads: [t],
      close: () => {
        throw new Error("close failed");
      },
    });
    await start(loops, "r1");
    t.end("complete");
    await vi.advanceTimersByTimeAsync(0);
    expect(reports).toEqual([{ runId: "r1", body: { status: "ok", summary: "ok" } }]);
    expect(errors).toHaveLength(1);
  });

  it("treats a missing or non-positive durationMinutes as the 60-minute default", async () => {
    const { loops, reports } = make({ minutes: 0 });
    await start(loops, "r1");
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    expect(reports).toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(reports[0]?.body).toEqual({ status: "failed", summary: "time cap reached" });
  });

  it("recovers an interrupted run in the background: reports first, then marks the thread closed, even when the report fails", async () => {
    const row: SavedThread = { id: "w/loop-x-r1", conversationId: "1", kind: "loop", workItemId: ID, runId: "r1", title: "t" };
    saveThread(den, row);
    const { loops, reports, errors } = make({ failReport: true });
    loops.recoverSaved([row]); // returns at once, not a promise
    expect(loadThreads(den)[0]?.closedReason).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5000);
    expect(loadThreads(den)[0]?.closedReason).toBe("wolfd restarted");
    expect(reports).toEqual([]);
    expect(errors).toHaveLength(1);
  });
});

describe("loop run model", () => {
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const failed = { status: "failed", summary: "time cap reached" };

  it("keeps the first cap timer across the retry on the default", async () => {
    const t = fakeThread();
    const { loops, reports } = make({ threads: [t], minutes: 10, pick: PICK });
    await start(loops, "r1");
    await vi.advanceTimersByTimeAsync(8 * 60_000);
    t.end("error");
    await settle();
    expect(t.submits).toBe(2);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(reports.map((r) => r.body)).toEqual([{ ...failed, model: DEFAULT, fallbackFrom: PICK }]);
  });

  it("sends nothing more when the cap expires while the model is being switched", async () => {
    const t = fakeThread();
    let switched!: () => void;
    t.onRefresh = (n) => (n === 2 ? new Promise<void>((r) => (switched = r)) : Promise.resolve());
    const { loops, reports } = make({ threads: [t], minutes: 1, pick: PICK });
    await start(loops, "r1");
    t.end("error");
    await vi.advanceTimersByTimeAsync(60_000);
    switched();
    await settle();
    expect(t.submits).toBe(1);
    expect(reports.map((r) => r.body)).toEqual([{ ...failed, model: PICK }]);
  });

  it("runs the default, and says so, when the pick cannot be configured", async () => {
    const t = fakeThread();
    t.refreshFails = [1];
    const { loops, errors } = make({ threads: [t], pick: PICK });
    expect(await start(loops, "r1")).toMatchObject({ status: "started", model: DEFAULT, fallbackFrom: PICK });
    expect(String(errors[0])).toContain("configure refused");
    expect(loadThreads(den)[0].model).toBeUndefined();
  });

  it("fails the run on the pick when the default cannot be configured for the retry", async () => {
    const t = fakeThread();
    t.refreshFails = [2];
    const { loops, reports } = make({ threads: [t], pick: PICK });
    await start(loops, "r1");
    t.end("error");
    await settle();
    expect(t.submits).toBe(1);
    expect(reports.map((r) => r.body)).toEqual([{ status: "failed", summary: "the turn ended in an error", model: PICK }]);
  });

  it("keeps the model fields through a network error, and resends at once without them when refused, keeping the retry", async () => {
    const t = fakeThread();
    const sent: LoopRunResultBody[] = [];
    const answers = [new Error("socket hang up"), new V1ClientError("invalid_request", "unrecognized keys"), undefined];
    const { loops, reports } = make({
      threads: [t],
      pick: PICK,
      send: (body) => {
        sent.push(body);
        const e = answers.shift();
        if (e) throw e;
      },
    });
    await start(loops, "r1");
    t.end("complete");
    await vi.advanceTimersByTimeAsync(1000);
    const full = { status: "ok", summary: "ok", model: PICK };
    expect(sent).toEqual([full, full, { status: "ok", summary: "ok" }]);
    expect(reports).toHaveLength(1);
  });

  it("uses the network retry after the refusal resend", async () => {
    const t = fakeThread();
    const answers = [new V1ClientError("invalid_request", "unrecognized keys"), new Error("socket hang up"), undefined];
    const { loops, reports, errors } = make({
      threads: [t],
      pick: PICK,
      send: () => {
        const e = answers.shift();
        if (e) throw e;
      },
    });
    await start(loops, "r1");
    t.end("complete");
    await vi.advanceTimersByTimeAsync(1000);
    expect(reports.map((r) => r.body)).toEqual([{ status: "ok", summary: "ok" }]);
    expect(errors).toEqual([]);
  });
});
