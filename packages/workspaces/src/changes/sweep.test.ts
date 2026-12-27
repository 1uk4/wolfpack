import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createChangeTracker, sweepChangeSnapshots } from "./index.js";

describe("change snapshot sweep", () => {
  it("removes snapshot dirs of threads that are not live and keeps live ones", async () => {
    const den = mkdtempSync(join(tmpdir(), "chg-sweep-"));
    try {
      for (const t of ["live-1", "dead-1", "dead-2"]) mkdirSync(join(den, "changes", t, "set", "pre"), { recursive: true });
      const removed = await sweepChangeSnapshots(den, ["live-1"]);
      expect(removed.sort()).toEqual(["dead-1", "dead-2"]);
      expect(existsSync(join(den, "changes", "live-1"))).toBe(true);
      expect(existsSync(join(den, "changes", "dead-1"))).toBe(false);
      expect(await sweepChangeSnapshots(join(den, "nope"), [])).toEqual([]);
    } finally {
      rmSync(den, { recursive: true, force: true });
    }
  });

  it("keeps a live thread whose id contains a slash and removes a dead one", async () => {
    const den = mkdtempSync(join(tmpdir(), "chg-sweep-"));
    const root = mkdtempSync(join(tmpdir(), "chg-sweep-root-"));
    try {
      const tr = createChangeTracker({ denDir: den });
      for (const t of ["ada/home", "ada/dead"]) {
        const set = tr.openSet({ threadId: t, root });
        await tr.noteTouch(set.id, join(root, "f.txt"));
      }
      expect(await sweepChangeSnapshots(den, ["ada/home"])).toEqual(["ada/dead"]);
      expect(existsSync(join(den, "changes", "ada%2Fhome"))).toBe(true);
      expect(existsSync(join(den, "changes", "ada%2Fdead"))).toBe(false);
    } finally {
      rmSync(den, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
});
