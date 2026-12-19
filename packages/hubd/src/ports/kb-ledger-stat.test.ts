import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLedgerStatPort } from "./kb-ledger-stat.js";

describe("ledger stat port", () => {
  it("returns size and mtime of a file, undefined for a missing one", () => {
    const d = mkdtempSync(join(tmpdir(), "hubd-ls-"));
    try {
      writeFileSync(join(d, "l"), "abc");
      const p = createLedgerStatPort();
      expect(p.stat(join(d, "l"))?.size).toBe(3);
      expect(p.stat(join(d, "l"))?.mtimeMs).toBeGreaterThan(0);
      expect(p.stat(join(d, "none"))).toBeUndefined();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
