import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createWorkDirProbePort } from "./work-dir-probe.js";

describe("work dir probe port", () => {
  it("a listable dir is readable; a missing path, a plain file and a mode-000 dir are not", () => {
    const d = mkdtempSync(join(tmpdir(), "hubd-wdp-"));
    const p = createWorkDirProbePort();
    try {
      writeFileSync(join(d, "f"), "");
      expect(p.isReadableDir(d)).toBe(true);
      expect(p.isReadableDir(join(d, "none"))).toBe(false);
      expect(p.isReadableDir(join(d, "f"))).toBe(false);
      expect(p.exists(join(d, "f"))).toBe(true);
      chmodSync(d, 0o000);
      expect(p.isReadableDir(d)).toBe(false);
    } finally {
      chmodSync(d, 0o755);
      rmSync(d, { recursive: true, force: true });
    }
  });
});
