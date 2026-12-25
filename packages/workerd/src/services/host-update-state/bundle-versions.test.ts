import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readBundleComponents } from "./bundle-versions.js";

describe("readBundleComponents", () => {
  it("reads versions.json components, and falls back to workerd's own version outside a bundle", () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-"));
    try {
      writeFileSync(join(dir, "versions.json"), JSON.stringify({ schema: 1, components: { cli: "0.1.0", hubd: "0.2.0-main.5", bad: 3 } }));
      expect(readBundleComponents(join(dir, "versions.json"), "9.9.9")).toEqual({ cli: "0.1.0", hubd: "0.2.0-main.5" });
      writeFileSync(join(dir, "long.json"), JSON.stringify({ components: { ok: "1.0.0", big: "9".repeat(65), ["k".repeat(33)]: "1.0.0" } }));
      expect(readBundleComponents(join(dir, "long.json"))).toEqual({ ok: "1.0.0" });
      expect(readBundleComponents(join(dir, "missing.json"), "0.2.0")).toEqual({ workerd: "0.2.0" });
      expect(readBundleComponents(join(dir, "missing.json"))).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
