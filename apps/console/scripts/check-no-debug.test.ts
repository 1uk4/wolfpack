import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "check-no-debug.mjs");

const check = (chunk: string | undefined): number | null => {
  const out = mkdtempSync(join(tmpdir(), "no-debug-"));
  if (chunk !== undefined) {
    mkdirSync(join(out, "_next", "chunks"), { recursive: true });
    writeFileSync(join(out, "_next", "chunks", "a.js"), chunk);
  }
  const { status } = spawnSync("node", [script, out], { encoding: "utf8" });
  rmSync(out, { recursive: true });
  return status;
};

describe("release bundle check", () => {
  it("fails an export that carries the recorder or its marks, and one with no scripts at all", () => {
    assert.equal(check(`fetch("/v1/health")`), 0);
    assert.equal(check(`fetch("/__debug/records",{method:"POST"})`), 1);
    assert.equal(check(`performance.measure("wp-debug:apply")`), 1);
    assert.equal(check(undefined), 1);
  });
});
