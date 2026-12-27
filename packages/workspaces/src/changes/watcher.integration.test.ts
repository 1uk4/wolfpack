import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createChangeTracker } from "./index.js";
import { createWatcher } from "./watcher.js";

describe("watcher", () => {
  it("caps a burst of 100 changes at 4 flushes per second and keeps every path", () => {
    let t = 0;
    const timers: { at: number; fn: () => void }[] = [];
    let fire!: (p: string) => void;
    const flushes: string[][] = [];
    createWatcher({
      root: "/r",
      isIgnored: (p) => p.includes("node_modules"),
      onFlush: (paths) => flushes.push([...paths].sort()),
      clock: {
        now: () => t,
        setTimeout: (fn, ms) => {
          const h = { at: t + ms, fn };
          timers.push(h);
          return h;
        },
        clearTimeout: (h) => {
          timers.splice(timers.indexOf(h as never), 1);
        },
      },
      watch: (_root, cb) => {
        fire = (p) => cb(p);
        return { close() {} };
      },
    });
    const advance = (to: number) => {
      while (timers.length && Math.min(...timers.map((x) => x.at)) <= to) {
        timers.sort((a, b) => a.at - b.at);
        const n = timers.shift()!;
        t = n.at;
        n.fn();
      }
      t = to;
    };
    for (let i = 0; i < 100; i++) {
      fire(`f${i}.txt`);
      fire("node_modules/x.js");
      advance(i * 10);
    }
    advance(1000);
    expect(flushes.length).toBeLessThanOrEqual(4);
    expect(flushes.flat().length).toBe(100);
  });

  describe("with a real directory", () => {
    let root = "";
    afterEach(() => rmSync(root, { recursive: true, force: true }));
    it("reports a file written by an untracked process as a watcher-sourced change", async () => {
      root = mkdtempSync(join(tmpdir(), "chg-watch-"));
      const den = mkdtempSync(join(tmpdir(), "chg-den-"));
      const tracker = createChangeTracker({ denDir: den });
      const set = tracker.openSet({ threadId: "t", root, watch: true });
      await new Promise((r) => setTimeout(r, 100));
      writeFileSync(join(root, "w.txt"), "x\n");
      await new Promise<void>((resolve, reject) => {
        const to = setTimeout(() => reject(new Error("no change event")), 4000);
        tracker.on("change", () => {
          clearTimeout(to);
          resolve();
        });
      });
      expect(tracker.getSet(set.id)!.files).toEqual([{ path: "w.txt", status: "M", added: 0, removed: 0, binary: false, source: "watcher" }]);
      await tracker.closeThread("t");
      rmSync(den, { recursive: true, force: true });
    });
  });
});

describe("watcher on linux (per-directory watches)", () => {
  const mk = () => {
    const root = mkdtempSync(join(tmpdir(), "chg-lin-"));
    for (const d of ["src/deep", "node_modules/pkg", ".git/objects", "dist", ".pnpm-store/v3"]) mkdirSync(join(root, d), { recursive: true });
    return root;
  };
  const isIgnored = (p: string) => /node_modules|\.git|dist|\.pnpm-store/.test(p);
  const settle = () => new Promise((r) => setTimeout(r, 150));

  it("puts no watch on ignored directories", async () => {
    const root = mk();
    const watched: string[] = [];
    const w = createWatcher({
      root,
      platform: "linux",
      isIgnored,
      onFlush: () => {},
      watchDir: (d) => {
        watched.push(d.slice(root.length));
        return { close() {} };
      },
    });
    await settle();
    expect(watched.sort()).toEqual(["", "/src", "/src/deep"]);
    expect(w.mode()).toBe("dirs");
    w.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("falls back to polling dirty paths once over the watch budget, and on ENOSPC", async () => {
    const root = mk();
    const logs: string[] = [];
    const flushes: string[][] = [];
    const timers: (() => void)[] = [];
    const clock = {
      now: () => 0,
      setTimeout: (fn: () => void) => {
        timers.push(fn);
        return fn;
      },
      clearTimeout: () => {},
    };
    const w = createWatcher({
      root,
      platform: "linux",
      isIgnored,
      budget: 2,
      clock,
      log: (m) => logs.push(m),
      pollPaths: () => [join(root, "src/a.ts")],
      onFlush: (p) => flushes.push([...p]),
      watchDir: () => ({ close() {} }),
    });
    await settle();
    expect(w.mode()).toBe("poll");
    expect(logs.length).toBe(1);
    timers.splice(0).forEach((f) => f()); // the poll tick, then the flush window
    timers.splice(0).forEach((f) => f());
    expect(flushes).toEqual([[join(root, "src/a.ts")]]);
    w.close();

    const full = createWatcher({
      root,
      platform: "linux",
      isIgnored,
      onFlush: () => {},
      log: () => {},
      watchDir: () => {
        throw Object.assign(new Error("full"), { code: "ENOSPC" });
      },
    });
    await settle();
    expect(full.mode()).toBe("poll");
    full.close();
    rmSync(root, { recursive: true, force: true });
  });
});
