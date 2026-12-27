/** LoopThreads' run lifecycle with fake collaborators: start-failure cleanup, the cap timer, a close that throws, background recovery. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    submit: async () => {
      if (o.submitFails) throw new Error("engine refused");
    },
    end: (reason: string) => cb?.({ type: "turn-end", reason }),
    observing: () => cb !== undefined,
  };
  return t;
}

function make(o: { threads?: Array<ReturnType<typeof fakeThread>>; minutes?: number; close?: () => void; failReport?: boolean } = {}) {
  const reports: Array<{ runId: string; body: LoopRunResultBody }> = [];
  const queue = [...(o.threads ?? [fakeThread()])];
  const threads = new Map<string, ThreadRuntime>();
  const errors: unknown[] = [];
  const loops = new LoopThreads({
    name: "w",
    opts: { den, conversations: { create: async () => ({ id: "1" }) }, onError: (e: unknown) => errors.push(e) } as never,
    threads,
    homeId: "w/home",
    registry: { makeThread: () => queue.shift() as never } as never,
    focusStore: { bindFeature: () => {}, unbind: () => {} } as never,
    emit: () => {},
    close: o.close ?? (() => {}),
    readItem: async () => ({ title: "T", domain: "wolfpack", prompt: "p", durationMinutes: o.minutes ?? 60 }),
    report: async (_w, runId, body) => {
      if (o.failReport) throw new Error("hub down");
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
