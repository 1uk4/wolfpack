import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "./check.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A git repo whose ci.yml has the given steps in its checks job. */
function repo(steps: object[]): string {
  const root = mkdtempSync(join(tmpdir(), "ci-check-"));
  dirs.push(root);
  execFileSync("git", ["init", "-q", root]);
  mkdirSync(join(root, ".github/workflows"), { recursive: true });
  writeFileSync(join(root, ".github/workflows/ci.yml"), JSON.stringify({ jobs: { checks: { steps }, typecheck: { steps: [] } } }));
  mkdirSync(join(root, "sub"));
  return root;
}

describe("ci check: running", () => {
  it("runs every check from any directory, shows only failed output, and exits 1 on a real failure", async () => {
    const root = repo([
      { name: "bad", run: "echo bad-output; exit 3" },
      { name: "good", env: { WHO: "step-env" }, run: 'echo good-output; echo "$WHO" > ran-good' },
    ]);
    let out = "";
    const code = await runCheck([], { cwd: join(root, "sub"), print: (t) => (out += `${t}\n`) });
    expect(code).toBe(1);
    expect(readFileSync(join(root, "ran-good"), "utf8")).toBe("step-env\n");
    expect(out).toMatch(/FAIL +bad +\d+\.\ds/);
    expect(out).toMatch(/ok +good +\d+\.\ds/);
    expect(out).toContain("bad-output");
    expect(out).not.toContain("good-output\n");
  });

  it("exits 0 when the only failure is warn-only, and still shows it", async () => {
    const root = repo([{ name: "guard", "continue-on-error": true, run: "echo guard-output; exit 1" }]);
    let out = "";
    expect(await runCheck([], { cwd: root, print: (t) => (out += `${t}\n`) })).toBe(0);
    expect(out).toMatch(/warn +guard/);
    expect(out).toContain("guard-output");
  });

  it("kills the checks' whole process trees when interrupted", async () => {
    const root = repo([{ name: "slow", run: "sleep 60 & echo $! > pid; wait" }]);
    const signals = new EventEmitter();
    const done = runCheck([], { cwd: root, print: () => {}, signals });
    const pidFile = join(root, "pid");
    while (!existsSync(pidFile) || !readFileSync(pidFile, "utf8").endsWith("\n")) await new Promise((r) => setTimeout(r, 20));
    const pid = Number(readFileSync(pidFile, "utf8"));
    signals.emit("SIGINT");
    expect(await done).toBe(1);
    await expect
      .poll(() => {
        try {
          process.kill(pid, 0);
          return "alive";
        } catch {
          return "gone";
        }
      })
      .toBe("gone");
  });

  it("stops a check that exceeds its time limit and reports it as timed out", async () => {
    const root = repo([{ name: "hang", run: "sleep 5" }]);
    let out = "";
    expect(await runCheck([], { cwd: root, print: (t) => (out += `${t}\n`), timeoutMs: 200 })).toBe(1);
    expect(out).toMatch(/FAIL +hang .*timed out/);
  });

  it("sets CI=true as CI does, and says what only CI runs", async () => {
    const root = repo([{ name: "env", run: 'echo "$CI" > ci-value' }]);
    let out = "";
    await runCheck([], { cwd: root, print: (t) => (out += `${t}\n`) });
    expect(readFileSync(join(root, "ci-value"), "utf8")).toBe("true\n");
    expect(out.trimEnd().split("\n").at(-1)).toContain("vitest, console tests and install e2e run only in CI");
  });
});
