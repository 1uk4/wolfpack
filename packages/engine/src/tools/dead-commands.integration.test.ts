import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { machineId } from "@wolfpack/usage";
import { endDeadCommands } from "./dead-commands.js";
import { parseWolfd, setWolfdIdentity, tagEnv, wolfdAlive } from "./proc-tag.js";

const dirs: string[] = [];
const pids: number[] = [];
const saved = { PATH: process.env.PATH, TZ: process.env.TZ };
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const pid of pids.splice(0)) if (running(pid)) process.kill(pid, "SIGKILL");
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const DEAD_WOLFD = "uabcd:999999999:long_ago";
const HOST = machineId().replace(/\s+/g, "_");
const IDLE = "setTimeout(() => {}, 50000)";

const running = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
function orphan(): number {
  const start = `const c = require("node:child_process").spawn("/bin/sleep", ["50"], { detached: true, stdio: "ignore", env: {} }); console.log(c.pid); c.unref();`;
  const pid = Number(execFileSync(process.execPath, ["-e", start], { encoding: "utf8" }));
  pids.push(pid);
  return pid;
}
function idle(env: Record<string, string> = {}, detached = true): number {
  const child = spawn(process.execPath, ["-e", IDLE], { detached, stdio: "ignore", env });
  pids.push(child.pid!);
  return child.pid!;
}
async function printed(command: string, args: string[]): Promise<number[]> {
  const out = join(temp(), "out");
  const start = `const fs = require("node:fs"); require("node:child_process").spawn(${JSON.stringify(command)}, ${JSON.stringify(args)}, { detached: true, stdio: ["ignore", fs.openSync(${JSON.stringify(out)}, "w"), "ignore"], env: {} }).unref();`;
  execFileSync(process.execPath, ["-e", start]);
  const until = Date.now() + 10_000;
  while (!(existsSync(out) && readFileSync(out, "utf8").includes("\n")) && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  const found = readFileSync(out, "utf8").trim().split(" ").map(Number);
  pids.push(...found);
  return found;
}
const startOfPid = (pid: number) =>
  execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC" } })
    .trim()
    .replace(/\s+/g, "_");
const liveWolfd = (pid: number) => `uabcd:${pid}:${startOfPid(pid)}`;
const record = (pid: number, wolfd: string, cmdId: string, host = HOST) => `${pid} ${wolfd} ${cmdId} - ${host}\n`;

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "dead-commands-"));
  dirs.push(dir);
  return dir;
}
function records(files: Record<string, { text: string; ageS?: number }>): string {
  const dir = temp();
  for (const [name, f] of Object.entries(files)) {
    writeFileSync(join(dir, name), f.text);
    const at = Date.now() / 1000 - (f.ageS ?? 0);
    utimesSync(join(dir, name), at, at);
  }
  return dir;
}
function fakePs(before = ""): void {
  const bin = temp();
  writeFileSync(join(bin, "ps"), `#!/bin/sh\n${before}\n/bin/ps "$@" | sed -E 's/WOLFPACK_WOLFD=u?[0-9a-f]{8}:/HIDDEN=/g'\n`);
  chmodSync(join(bin, "ps"), 0o755);
  process.env.PATH = `${bin}:${saved.PATH}`;
}
function sweep(dir: string, lines: string[] = [], retryMs?: number): Promise<void> {
  if (process.env.PATH === saved.PATH) fakePs();
  return endDeadCommands(dir, (l) => lines.push(l), retryMs);
}

describe("ending what a dead wolfd's commands left", () => {
  it("leaves a process alone that started after the record of its pid was written", async () => {
    const other = orphan();
    const lines: string[] = [];
    const dir = records({ aa: { text: record(other, DEAD_WOLFD, "aa"), ageS: 3600 } });
    await sweep(dir, lines);
    expect(running(other)).toBe(true);
    expect(lines.join("\n")).toContain(`leaving process group ${other} alone`);
    expect(existsSync(join(dir, "aa"))).toBe(false);
  });

  it("ends a dead wolfd's command but not a live wolfd's, and gets past a damaged record", async () => {
    const live = orphan();
    const dead = orphan();
    const dir = records({
      aa: { text: record(live, liveWolfd(process.pid), "aa") },
      bb: { text: "half a rec" },
      cc: { text: record(dead, DEAD_WOLFD, "cc") },
    });
    await sweep(dir);
    expect([running(live), running(dead)]).toEqual([true, false]);
    expect(existsSync(join(dir, "aa"))).toBe(true);
  });

  it("keeps the commands and records of a live wolfd that is too busy to answer", async () => {
    const wolfd = idle();
    const command = orphan();
    const tagged = idle({ WOLFPACK_CMD: "aa", WOLFPACK_WOLFD: liveWolfd(wolfd) });
    const dir = records({ aa: { text: record(command, liveWolfd(wolfd), "aa") } });
    process.kill(wolfd, "SIGSTOP");
    await sweep(dir);
    expect([running(command), running(tagged)]).toEqual([true, true]);
    expect(existsSync(join(dir, "aa"))).toBe(true);
  });

  it("leaves another machine's record alone", async () => {
    const command = orphan();
    const dir = records({ aa: { text: record(command, DEAD_WOLFD, "aa", "another-host") } });
    await sweep(dir);
    expect(running(command)).toBe(true);
    expect(existsSync(join(dir, "aa"))).toBe(true);
  });

  it("drops another machine's record after a week without signalling its process", async () => {
    const command = orphan();
    const dir = records({ aa: { text: record(command, DEAD_WOLFD, "aa", "another-host"), ageS: 8 * 86_400 } });
    await sweep(dir);
    expect(existsSync(join(dir, "aa"))).toBe(false);
    expect(running(command)).toBe(true);
  });

  it("leaves a group alone once the recorded process has left it", async () => {
    const leave = `use POSIX; my $outer = getpgrp(); setpgid(0, 0); my $member = fork(); if (!$member) { close STDOUT; exec "/bin/sleep", "50" } setpgid(0, $outer); $| = 1; print "$$ $member\\n"; sleep 50`;
    const [, shell, member] = await printed("/bin/sh", ["-c", `echo $$ | tr '\\n' ' '; /usr/bin/perl -e '${leave}'; true`]);
    const dir = records({ aa: { text: record(shell!, DEAD_WOLFD, "aa") } });
    const lines: string[] = [];
    await sweep(dir, lines);
    expect(lines.join("\n")).toContain(`leaving process group ${shell} alone`);
    expect(running(member!)).toBe(true);
  });

  it("spares a live wolfd's processes under a dead wolfd's command", async () => {
    const wolfd = idle();
    const env = JSON.stringify({ WOLFPACK_CMD: "ee", WOLFPACK_WOLFD: liveWolfd(wolfd) });
    const shell = `const c = require("node:child_process").spawn(process.execPath, ["-e", "${IDLE}"], { stdio: "ignore", env: ${env} }); console.log(process.pid + " " + c.pid); ${IDLE};`;
    const [command, nested] = await printed(process.execPath, ["-e", shell]);
    await sweep(records({ aa: { text: record(command!, DEAD_WOLFD, "aa") } }));
    expect([running(command!), running(nested!)]).toEqual([false, true]);
  });

  it("spares the processes of its own group", async () => {
    const own = idle({ WOLFPACK_CMD: "aa" }, false);
    const command = orphan();
    await sweep(records({ aa: { text: record(command, DEAD_WOLFD, "aa") } }));
    expect([running(own), running(command)]).toEqual([true, false]);
  });

  it("asks ps about no wolfd one at a time", async () => {
    const log = join(temp(), "calls");
    fakePs(`echo "$*" >>${log}`);
    const wolfd = idle();
    const identity = liveWolfd(wolfd);
    idle({ WOLFPACK_CMD: "ee", WOLFPACK_WOLFD: identity });
    idle({ WOLFPACK_CMD: "ff", WOLFPACK_WOLFD: identity });
    writeFileSync(log, "");
    await sweep(records({ aa: { text: record(orphan(), DEAD_WOLFD, "aa") } }));
    expect(readFileSync(log, "utf8")).not.toMatch(/(^| )-p /m);
  });

  it("tries again after a sweep that failed", async () => {
    const command = orphan();
    const broken = join(temp(), "broken");
    writeFileSync(broken, "");
    fakePs(`[ -e ${broken} ] && exit 1`);
    const lines: string[] = [];
    await sweep(records({ aa: { text: record(command, DEAD_WOLFD, "aa") } }), lines, 50);
    expect(running(command)).toBe(true);
    expect(lines.join("\n")).toContain("could not end");
    rmSync(broken);
    const until = Date.now() + 5_000;
    while (running(command) && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
    expect(running(command)).toBe(false);
  });
});

describe("telling whether a wolfd is alive", () => {
  const identity = () => {
    const env: Record<string, string | undefined> = {};
    tagEnv(env, "t", "main");
    return env.WOLFPACK_WOLFD!;
  };

  it("knows a live wolfd when the time zone or locale differs from the one it started in", () => {
    process.env.TZ = "America/Los_Angeles";
    setWolfdIdentity();
    const own = identity();
    process.env.TZ = "Asia/Tokyo";
    expect(wolfdAlive(parseWolfd(own)!)).toBe(true);
  });

  it("counts an older wolfd's identity as alive while its pid runs", () => {
    expect(wolfdAlive(parseWolfd(`abcd:${process.pid}:Thu_Jan__1_00:00:00_1970`)!)).toBe(true);
    expect(wolfdAlive(parseWolfd("abcd:999999999:long_ago")!)).toBe(false);
  });

  it("counts a wolfd as alive when ps cannot say when it started", () => {
    fakePs("exit 1");
    expect(wolfdAlive({ pid: process.pid, start: "Thu_Jan__1_00:00:00_1970" })).toBe(true);
  });

  it("writes an identity an older wolfd cannot take for a dead one", () => {
    setWolfdIdentity();
    expect(identity()).not.toMatch(/^[0-9a-f]+:\d+:\S+$/);
  });
});
