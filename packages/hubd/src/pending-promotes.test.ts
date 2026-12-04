/** Pending promotes: drain() lets shutdown wait for a record that nobody awaited (the graduation announce fires it and moves on). */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
});
