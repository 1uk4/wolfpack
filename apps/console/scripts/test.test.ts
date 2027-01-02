import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./test.sh", import.meta.url));

function shardRun(splitScript: string) {
  const dir = mkdtempSync(join(tmpdir(), "console-test-shard-"));
  try {
    for (const d of ["scripts", "src", "node_modules/.bin"]) mkdirSync(join(dir, d), { recursive: true });
    copyFileSync(SCRIPT, join(dir, "scripts/test.sh"));
    writeFileSync(join(dir, "scripts/shard-files.mjs"), splitScript);
    writeFileSync(join(dir, "src/a.test.tsx"), "");
    const tsx = join(dir, "node_modules/.bin/tsx");
    writeFileSync(tsx, "#!/bin/sh\necho RAN\n");
    chmodSync(tsx, 0o755);
    return spawnSync("bash", [join(dir, "scripts/test.sh")], { env: { ...process.env, CONSOLE_TEST_SHARD: "2/5" }, encoding: "utf8", timeout: 30_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the console test script", () => {
  it("fails, naming the shard, when the split script crashes", () => {
    const run = shardRun('console.log("src/a.test.tsx"); process.exit(3);');
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /shard 2\/5/);
    assert.doesNotMatch(run.stdout, /RAN/);
  });

  it("fails, naming the shard, when the shard is empty", () => {
    const run = shardRun('console.log("");');
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /shard 2\/5/);
    assert.doesNotMatch(run.stdout, /RAN/);
  });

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
