import { describe, expect, it } from "vitest";
import { createViewedRoots } from "./viewed-roots.js";
import { maxActiveRoots, watcherBudget } from "./workspace-contexts.js";

function fake() {
  let t = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let n = 0;
  const clock = {
    now: () => t,
    setTimeout: (fn: () => void, ms: number) => {
      const id = ++n;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimeout: (h: unknown) => {
      timers.delete(h as number);
    },
  };
  const advance = (ms: number) => {
    t += ms;
    for (const [id, x] of [...timers])
      if (x.at <= t) {
        timers.delete(id);
        x.fn();
      }
  };
  const started: string[] = [];
  const closed: string[] = [];
  const changed: string[] = [];
  const make = (max: number, opts: { fail?: boolean } = {}) =>
    createViewedRoots({
      clock,
      max,
      idleMs: 600_000,
      startWatch: (root, onChange) => {
        if (opts.fail) throw new Error("ENOSPC");
        started.push(root);
        void onChange;
        return {
          close: () => {
            closed.push(root);
          },
        };
      },
      onChange: (r) => changed.push(r),
    });
  return { advance, started, closed, changed, make };
}

describe("viewed roots", () => {
  it("starts no watcher until a root is viewed, and not twice for the same root", () => {
    const f = fake();
    const v = f.make(5);
    expect(f.started).toEqual([]);
    v.touch("/w/a");
    v.touch("/w/a");
    expect(f.started).toEqual(["/w/a"]);
  });
  it("releases a root after ten idle minutes, and a request resets the idle timer", () => {
    const f = fake();
    const v = f.make(5);
    v.touch("/w/a");
    f.advance(500_000);
    v.touch("/w/a");
    f.advance(500_000);
    expect(f.closed).toEqual([]);
    f.advance(100_001);
    expect(f.closed).toEqual(["/w/a"]);
    expect(v.active()).toEqual([]);
  });
  it("keeps at most max roots, dropping the least recently viewed (linux: two)", () => {
    const f = fake();
    const v = f.make(maxActiveRoots("linux"));
    v.touch("/w/a");
    v.touch("/w/b");
    v.touch("/w/c");
    expect(f.closed).toEqual(["/w/a"]);
    expect(v.active()).toEqual(["/w/b", "/w/c"]);
    expect(watcherBudget(2)).toBe(3000);
  });
  it("a failing watcher never throws to the caller", () => {
    const f = fake();
    const v = f.make(2, { fail: true });
    expect(() => v.touch("/w/a")).not.toThrow();
    expect(v.active()).toEqual([]);
  });
});
