import { execFileSync, spawn } from "node:child_process";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { describe, expect, it } from "vitest";
import { listTagged, reapAfterBash, tagEnv } from "./proc-tag.js";
import { prepareCodingBash } from "./tools.js";

const LOOP = "setTimeout(()=>{},15000)"; // idle, self-expiring after 15 s: the reaper's decisions need no CPU
// root: starts a child (same env) and prints its pid, then spins
const ROOT = `const c=require("child_process").spawn(process.execPath,["-e",${JSON.stringify(LOOP)}],{stdio:"ignore"});console.log(c.pid);${LOOP}`;
// root: runs a child that backgrounds a loop and exits at once (the loop is reparented to init), prints the loop's pid, then spins
const KID = `const c=require("child_process").spawn(process.execPath,["-e",${JSON.stringify(LOOP)}],{stdio:"ignore",detached:true});c.unref();console.log(c.pid)`;
const ORPHAN_ROOT = `const o=require("child_process").execFileSync(process.execPath,["-e",${JSON.stringify(KID)}],{encoding:"utf8"});console.log(o.trim());${LOOP}`;
const NO_TERM = `process.on("SIGTERM",()=>{});${LOOP}`;

// a child of this test process stays a zombie until reaped: that is dead too
const alive = (pid: number) => {
  try {
    return !/^Z/.test(execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim());
  } catch {
    return false;
  }
};
const until = async (f: () => boolean, ms: number) => {
  const e = Date.now() + ms;
  while (!f() && Date.now() < e) await new Promise((r) => setTimeout(r, 50));
};

const pids: number[] = [];
const cleanEnv = (): Record<string, string> => {
  const e = { ...process.env } as Record<string, string>;
  delete e.WOLFPACK_KEEP;
  delete e.WOLFPACK_KEEP_TREE;
  return e;
};
const start = (code: string, env: Record<string, string>, argv: string[] = []): number => {
  const c = spawn(process.execPath, ["-e", code, ...argv], { detached: true, stdio: "ignore", env: { ...cleanEnv(), ...env } });
  c.unref();
  pids.push(c.pid!);
  return c.pid!;
};
// keepPid: start through sh so the root gets WOLFPACK_KEEP=<its own pid>, as the test runner does
const startRoot = async (env: Record<string, string>, keepPid = false, code = ROOT): Promise<{ root: number; child: number }> => {
  const c = (
    keepPid
      ? (o: object) => spawn("/bin/sh", ["-c", 'WOLFPACK_KEEP=$$ exec "$@"', "sh", process.execPath, "-e", code], o)
      : (o: object) => spawn(process.execPath, ["-e", code], o)
  )({ detached: true, stdio: ["ignore", "pipe", "ignore"], env: { ...cleanEnv(), ...env } });
  c.unref();
  pids.push(c.pid!);
  const child = await new Promise<number>((r) => c.stdout!.once("data", (d) => r(+String(d).trim())));
  pids.push(child);
  return { root: c.pid!, child };
};
const killAll = () => {
  for (const p of pids.splice(0)) {
    try {
      process.kill(p, "SIGKILL");
    } catch {
      /* gone */
    }
  }
};
const seen = (...ps: number[]) => until(() => ps.every((p) => listTagged().some((t) => t.pid === p)), 5000);

describe("reaping after a bash command", () => {
  it("kills the command's loops, leaves foreign and keep-marked processes alone, and kills a SIGTERM-ignorer after the grace", async () => {
    try {
      let orphan = 0,
        orphanRoot = 0,
        mine = 0,
        noTerm = 0,
        spoof = 0,
        foreign = 0,
        keepRoot = 0,
        keepChild = 0,
        treeRoot = 0,
        treeChild = 0;
      const tool = reapAfterBash(
        {
          execute: async () => {
            const env: Record<string, string> = {};
            const id = tagEnv(env, "thr", "main");
            mine = start(LOOP, env);
            noTerm = start(NO_TERM, env);
            spoof = start(LOOP, {}, [`WOLFPACK_CMD=${id}`]); // argv only, env untagged
            foreign = start(LOOP, { WOLFPACK_OWNER: "other/main", WOLFPACK_CMD: "foreign-cmd" });
            ({ root: keepRoot, child: keepChild } = await startRoot(env, true));
            ({ root: orphanRoot, child: orphan } = await startRoot(env, true, ORPHAN_ROOT));
            ({ root: treeRoot, child: treeChild } = await startRoot({ ...env, WOLFPACK_KEEP_TREE: "self" }));
            await seen(mine, noTerm, foreign, keepRoot, keepChild, treeRoot, treeChild, orphan);
            return "ok";
          },
        },
        { graceMs: 500 },
      );
      expect(await tool.execute()).toBe("ok");
      await until(() => !alive(mine) && !alive(keepChild) && !alive(orphan), 3000);
      expect(alive(mine)).toBe(false);
      expect(alive(keepChild)).toBe(false); // KEEP=<pid> spares the root only
      expect(alive(orphan)).toBe(false); // reparented to init, still reaped
      expect(alive(orphanRoot)).toBe(true);
      expect(alive(keepRoot)).toBe(true);
      expect(alive(treeRoot) && alive(treeChild)).toBe(true);
      expect(alive(foreign) && alive(spoof)).toBe(true);
      await until(() => !alive(noTerm), 4000); // TERM ignored: KILLed after the grace, in the background
      expect(alive(noTerm)).toBe(false);
    } finally {
      killAll();
    }
  }, 30000);

  it("through the real bash tool, a backgrounded process is dead within 3 s of the result", async () => {
    try {
      const tool = reapAfterBash(createBashTool({ prepare: (execution, api) => prepareCodingBash(execution, api) }));
      let out = "";
      const api = {
        env: new NodeExecutionEnv({ cwd: process.cwd() }),
        output: (t: string) => {
          out += t;
        },
        retainedOutput: () => ({ text: out, truncated: false }),
        diagnostic: () => {},
        conversationId: undefined,
      };
      await (tool.execute as (...a: unknown[]) => Promise<unknown>)({ command: `node -e '${LOOP}' >/dev/null 2>&1 & echo PID=$!` }, api, {});
      const pid = +/PID=(\d+)/.exec(out)![1]!;
      pids.push(pid);
      await until(() => !alive(pid), 3000);
      expect(alive(pid)).toBe(false);
    } finally {
      killAll();
    }
  }, 30000);
});
