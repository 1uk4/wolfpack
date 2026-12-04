/** Pending promotes: drain() lets shutdown wait for a record that nobody awaited (the graduation announce fires it and moves on). */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPendingPromotes } from "./pending-promotes.js";

const tmp: string[] = [];
afterEach(() => { while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true }); });

describe("pending promotes drain", () => {
  it("resolves only after an un-awaited record has written its file and finished delivering", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-pending-"));
    tmp.push(dir);
    let runs = 0;
    const p = createPendingPromotes({
      dataDir: dir,
      now: () => new Date("2026-12-03T10:00:00Z"),
      run: async () => { runs++; return { status: 409, body: { id: "c-1", ok: false, code: "not_sent_offline" } }; },
    });
    void p.record({ itemId: "work-x-1", wolf: "alpha", host: "acme" });
    await p.drain();
    expect(JSON.parse(readFileSync(join(dir, "pending-promotes.json"), "utf8"))).toMatchObject({ v: 1, items: [{ itemId: "work-x-1", host: "acme" }] });
    expect(runs).toBe(1);
  });

  it("gives up waiting after the bound when a machine command never answers, and logs once", async () => {
    vi.useFakeTimers();
    try {
      const dir = mkdtempSync(join(tmpdir(), "hubd-pending-"));
      tmp.push(dir);
      const logs: string[] = [];
      const p = createPendingPromotes({
        dataDir: dir,
        now: () => new Date("2026-12-03T10:00:00Z"),
        run: () => new Promise(() => undefined),
        log: (m) => logs.push(m),
      });
      void p.record({ itemId: "work-x-1", wolf: "alpha", host: "acme" });
      let done = false;
      void p.drain().then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(4_900);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(done).toBe(true);
      expect(logs.filter((l) => /drain/.test(l))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("awaits a persist that starts while it is already draining", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-pending-"));
    tmp.push(dir);
    const p = createPendingPromotes({
      dataDir: dir,
      now: () => new Date("2026-12-03T10:00:00Z"),
      run: async () => ({ status: 409, body: { id: "c-1", ok: false, code: "not_sent_offline" } }),
    });
    void p.record({ itemId: "work-x-1", wolf: "alpha", host: "acme" });
    const drained = p.drain();
    void p.record({ itemId: "work-x-2", wolf: "alpha", host: "acme" });
    await drained;
    const items = (JSON.parse(readFileSync(join(dir, "pending-promotes.json"), "utf8")) as { items: { itemId: string }[] }).items;
    expect(items.map((i) => i.itemId).sort()).toEqual(["work-x-1", "work-x-2"]);
  });
});
