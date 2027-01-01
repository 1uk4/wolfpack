import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { endDeadCommands } from "./dead-commands.js";

const dirs: string[] = [];
const pids: number[] = [];
afterEach(() => {
  for (const pid of pids.splice(0)) if (running(pid)) process.kill(pid, "SIGKILL");
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const DEAD_WOLFD = "abcd:999999999:long_ago";

function orphan(): number {
  const start = `const c = require("node:child_process").spawn("/bin/sleep", ["50"], { detached: true, stdio: "ignore", env: {} }); console.log(c.pid); c.unref();`;
  const pid = Number(execFileSync(process.execPath, ["-e", start], { encoding: "utf8" }));
  pids.push(pid);
  return pid;
}
const running = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
function records(files: Record<string, { text: string; ageS?: number }>): string {
  const dir = mkdtempSync(join(tmpdir(), "dead-commands-"));
  dirs.push(dir);
  for (const [name, f] of Object.entries(files)) {
    writeFileSync(join(dir, name), f.text);
    const at = Date.now() / 1000 - (f.ageS ?? 0);
    utimesSync(join(dir, name), at, at);
  }
  return dir;
}
describe("ending what a dead wolfd's commands left", () => {
  it("leaves a process alone that started after the record of its pid was written", async () => {
    const other = orphan();
    const lines: string[] = [];
    const dir = records({ aa: { text: `${other} ${DEAD_WOLFD} aa -\n`, ageS: 3600 } });
    await endDeadCommands(dir, (l) => lines.push(l));
    expect(running(other)).toBe(true);
    expect(lines.join("\n")).toContain(`leaving process group ${other} alone`);
    expect(existsSync(join(dir, "aa"))).toBe(false);
  });

  it("ends a dead wolfd's command but not a live wolfd's, and gets past a damaged record", async () => {
    const live = orphan();
    const dead = orphan();
    const start = execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { encoding: "utf8" })
      .trim()
      .replace(/\s+/g, "_");
    const dir = records({
      aa: { text: `${live} abcd:${process.pid}:${start} aa -\n` },
      bb: { text: "half a rec" },
      cc: { text: `${dead} ${DEAD_WOLFD} cc -\n` },
    });
    await endDeadCommands(dir, () => {});
    expect([running(live), running(dead)]).toEqual([true, false]);
    expect(existsSync(join(dir, "aa"))).toBe(true);
  });
});
