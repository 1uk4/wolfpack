import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { killTagged, listTaggedPatient, listTaggedShared, listTaggedSweep } from "./proc-tag.js";

/** How long the stand-in `ps` takes, per call of the async and of the blocking listing. */
const ps = vi.hoisted(() => ({ asyncMs: [] as number[], syncMs: 0 }));
const out = vi.hoisted(() => (args: string[]) => `  4242 1 4242 00:05 99.0 0:05.00 node loop${args.includes("-E") ? " WOLFPACK_CMD=c1" : ""}\n`);

vi.mock("node:child_process", () => ({
  execFile: (_file: string, args: string[], _opts: unknown, done: (e: Error | null, out: string) => void) => {
    const timer = setTimeout(() => done(null, out(args)), ps.asyncMs.shift() ?? 0);
    return { kill: () => clearTimeout(timer), unref: () => {} };
  },
  execFileSync: (_file: string, args: string[], opts: { timeout?: number }) => {
    if (ps.syncMs > (opts.timeout ?? Infinity)) throw new Error("ETIMEDOUT");
    return out(args);
  },
}));

const platform = process.platform;
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(process, "platform", { value: "darwin" }); // Linux lists from /proc, not ps
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(process, "platform", { value: platform });
  ps.asyncMs = [];
  ps.syncMs = 0;
});

describe("listing time limits on a loaded machine", () => {
  it("still finds and signals a runaway when each listing takes far longer than a bash result would wait", async () => {
    ps.asyncMs = [15_000, 15_000];
    ps.syncMs = 15_000;
    const look = listTaggedSweep();
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await look).map((p) => p.pid)).toEqual([4242]);
    const signalled: number[] = [];
    const deps = { list: listTaggedPatient, signal: (pid: number) => signalled.push(pid), later: () => {}, protectedPids: () => [], ownPgid: () => -1 };
    expect(killTagged(() => true, deps)).toEqual([4242]);
    expect(signalled).toEqual([4242]);
  });

  it("does not hold a bash result's look behind a slow sweep listing", async () => {
    ps.asyncMs = [20_000]; // the sweep's env listing; every later ps answers at once
    const sweep = listTaggedSweep();
    await vi.advanceTimersByTimeAsync(0);
    let found: number[] | undefined;
    void listTaggedShared().then((procs) => (found = procs.map((p) => p.pid)));
    await vi.advanceTimersByTimeAsync(10);
    expect(found).toEqual([4242]);
    await vi.advanceTimersByTimeAsync(20_000);
    await sweep;
  });
});
