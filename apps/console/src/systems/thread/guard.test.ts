/** Guard over the git-tracked files of src/systems/thread: the cursor-only, SDK-only rules of decision 0090. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const files = execFileSync("git", ["ls-files", "src/systems/thread"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$|\/(testing|__fixtures__)\//.test(f));

describe("src/systems/thread", () => {
  it("tracks source files to check", () => {
    assert.ok(files.length > 0);
  });
  it("never sends the numeric from", () => {
    const bad = files.filter((f) =>
      /[?&]from=|\bfrom\s*:\s*(\d|[a-zA-Z_$][\w$.]*\s*[,}])/.test(readFileSync(join(root, f), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")),
    );
    assert.deepEqual(bad, []);
  });
  it("imports nothing from src/server or app/", () => {
    const bad = files.filter((f) => /["'](@\/(src\/server|app)|(\.\.\/)+(src\/)?server\/|(\.\.\/)+app\/)/.test(readFileSync(join(root, f), "utf8")));
    assert.deepEqual(bad, []);
  });
  it("names no /api/ route", () => {
    const bad = files.filter((f) => /["'`]\/api\//.test(readFileSync(join(root, f), "utf8")));
    assert.deepEqual(bad, []);
  });
});
