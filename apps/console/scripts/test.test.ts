import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./test.sh", import.meta.url));

describe("the console test script", () => {
  it("ends a file when its tests are done, whatever timers they left, and still fails a failing one", () => {
    const dir = mkdtempSync(join(tmpdir(), "console-test-exit-"));
    try {
      const file = join(dir, "left-timer.test.mjs");
      writeFileSync(
        file,
        `import { it } from "node:test";
it("leaves a timer", () => void setTimeout(() => {}, 600_000));
it("fails on purpose", () => { throw new Error("on purpose"); });`,
      );
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      env.CONSOLE_TEST_TIMINGS = "1";
      const run = spawnSync("bash", [SCRIPT, file], { env, encoding: "utf8", timeout: 30_000 });
      assert.equal(run.signal, null, "the run was still waiting on the timer");
      assert.equal(run.status, 1);
      assert.match(run.stdout, /fail 1\b/);
      assert.match(run.stdout, /failing tests:[\s\S]*Error: on purpose/);
      assert.match(run.stdout, /Slowest console test files \(1 files/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
