import { execFileSync, spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { listTagged, reapAfterBash, reapCommands, tagEnv } from "./proc-tag.js";

const LOOP = "const e=Date.now()+60000;while(Date.now()<e){}"; // bounded busy loop

// a child of this test process stays a zombie until reaped: that is dead too
const alive = (pid: number) => { try { return !/^Z/.test(execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim()); } catch { return false; } };
const until = async (f: () => boolean, ms: number) => { const e = Date.now() + ms; while (!f() && Date.now() < e) await new Promise((r) => setTimeout(r, 50)); };

describe("reaping after a bash command", () => {
  it("kills a backgrounded loop of the command, leaving foreign-tagged and KEEP loops alone", async () => {
    const pids: number[] = [];
    const start = (env: Record<string, string>) => { const c = spawn(process.execPath, ["-e", LOOP], { detached: true, stdio: "ignore", env: { ...process.env, WOLFPACK_KEEP: "0", ...env } }); c.unref(); pids.push(c.pid!); return c.pid!; };
    let mine = 0, keep = 0, foreign = 0;
    try {
      const tool = reapAfterBash({
        execute: async () => {
          const env: Record<string, string> = {};
          tagEnv(env, "thr", "main");
          mine = start(env);
          keep = start({ ...env, WOLFPACK_KEEP: "1" });
          foreign = start({ WOLFPACK_OWNER: "other/main", WOLFPACK_CMD: "foreign-cmd" });
          await until(() => [mine, keep, foreign].every((p) => listTagged().some((t) => t.pid === p)), 5000);
          return "ok";
        },
      }, { graceMs: 300 });
      expect(await tool.execute()).toBe("ok");
      await until(() => !alive(mine), 3000);
      expect(alive(mine)).toBe(false);
      expect(alive(keep)).toBe(true);
      expect(alive(foreign)).toBe(true);
      expect(await reapCommands(["foreign-cmd"], { protectedPids: () => [process.pid] }).then((r) => r.length)).toBe(1);
    } finally {
      for (const p of pids) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } }
    }
  });
});
