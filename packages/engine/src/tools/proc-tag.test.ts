import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  killTagged,
  liveCmdIds,
  parseProc,
  parsePs,
  reapAfterBash,
  reapCommands,
  reapsSettled,
  scanProc,
  setWolfdIdentity,
  shareListing,
  tagEnv,
  type TaggedProc,
} from "./proc-tag.js";

const row = (pid: number, ppid: number, rest: string) => `  ${pid} ${ppid} 100 01:02:03 97.5 00:01:30.00 ${rest}`;
const parse = (rows: Array<[number, number, string, string]>) =>
  parsePs(rows.map(([p, pp, cmd]) => row(p, pp, cmd)).join("\n"), rows.map(([p, pp, cmd, env]) => row(p, pp, `${cmd} ${env}`)).join("\n"));
const tag = (cmd: string, extra = "") => `PATH=/bin WOLFPACK_OWNER=t1/main WOLFPACK_CMD=${cmd} ${extra} HOME=/x`;
const keepOf = (procs: TaggedProc[]) => Object.fromEntries(procs.map((p) => [p.pid, p.keep]));

describe("process tag parsing", () => {
  it("reads tags from the env suffix of a Mac ps line and ignores untagged lines", () => {
    const procs = parse([
      [101, 100, "node -e loop", tag("abc123")],
      [102, 100, "vim file", "PATH=/bin"],
    ]);
    expect(procs).toEqual([
      {
        pid: 101,
        ppid: 100,
        pgid: 100,
        owner: "t1/main",
        cmdId: "abc123",
        keep: false,
        keepMark: "",
        treeMark: "",
        wolfd: "",
        cpu: 97.5,
        cpuTimeS: 90,
        elapsedS: 3723,
        command: "node -e loop",
      },
    ]);
  });

  it("does not treat an argv that merely contains WOLFPACK_CMD=... as tagged", () => {
    expect(parse([[7, 1, "grep WOLFPACK_CMD=abc WOLFPACK_OWNER=x/y", "PATH=/bin HOME=/x"]])).toEqual([]);
    // a real tag still wins over a spoofed one in argv
    expect(parse([[8, 1, "grep WOLFPACK_CMD=fake", tag("real")]]).map((p) => p.cmdId)).toEqual(["real"]);
  });

  it("keeps a WOLFPACK_KEEP=<pid> process only when the pid is its own, not its inheriting children or orphans", () => {
    const procs = parse([
      [10, 1, "vitest", tag("c", "WOLFPACK_KEEP=10")],
      [11, 10, "worker", tag("c", "WOLFPACK_KEEP=10")],
      [12, 1, "orphan", tag("c", "WOLFPACK_KEEP=10")],
      [13, 10, "other", tag("c")],
    ]);
    expect(keepOf(procs)).toEqual({ 10: true, 11: false, 12: false, 13: false });
  });

  it("keeps a WOLFPACK_KEEP_TREE=<pid> process and its descendants, not its siblings or ancestors", () => {
    const procs = parse([
      [20, 1, "sh", tag("c")],
      [21, 20, "server", tag("c", "WOLFPACK_KEEP_TREE=21")],
      [22, 21, "worker", tag("c", "WOLFPACK_KEEP_TREE=21")],
      [23, 22, "grandchild", tag("c")],
      [24, 20, "sibling", tag("c")],
    ]);
    expect(keepOf(procs)).toEqual({ 20: false, 21: true, 22: true, 23: true, 24: false });
  });

  it("reads a Linux /proc process (ppid, pgid, cpu, elapsed, tags)", () => {
    const stat = "42 (node (x)) R 9 77 77 0 -1 0 0 0 0 0 500 100 0 0 20 0 1 0 1000 0 0";
    const p = parseProc(42, "A=b\0WOLFPACK_OWNER=t/sub\0WOLFPACK_CMD=zz\0", stat, "node\0-e\0x\0", 20);
    expect(p).toMatchObject({ pid: 42, ppid: 9, pgid: 77, owner: "t/sub", cmdId: "zz", cpu: 60, cpuTimeS: 6, elapsedS: 10, command: "node -e x" });
  });
});

describe("reapAfterBash", () => {
  it("keeps concurrent calls' command ids apart and runs prepare inside the call's scope", async () => {
    const signalled: number[] = [];
    const procs = (id: string, pid: number): TaggedProc => ({
      pid,
      ppid: 1,
      pgid: pid,
      owner: "t/main",
      cmdId: id,
      keep: false,
      keepMark: "",
      treeMark: "",
      wolfd: "",
      cpu: 0,
      cpuTimeS: 0,
      elapsedS: 1,
      command: "x",
    });
    const ids: Record<string, string> = {};
    const deps = {
      list: () => Object.entries(ids).map(([k, id]) => procs(id, k === "a" ? 1 : 2)),
      signal: (pid: number) => {
        signalled.push(pid);
      },
      later: () => {},
      protectedPids: () => [],
      ownPgid: () => -1,
    };
    const tool = reapAfterBash(
      {
        execute: async (name: string, hold: number) => {
          await new Promise((r) => setTimeout(r, hold));
          ids[name] = tagEnv({}, "t", "main");
          await new Promise((r) => setTimeout(r, 20));
        },
      },
      deps,
    );
    await Promise.all([tool.execute("a", 30), tool.execute("b", 5)]);
    // b finishes first and reaps only its own id (pid 2); a then reaps its own (pid 1), never b's again
    expect(signalled).toEqual([2, 1]);
  });

  it("lists a call's command ids as live while it runs and drops them when it throws", async () => {
    const env: Record<string, string | undefined> = {};
    const tool = reapAfterBash(
      {
        execute: async () => {
          tagEnv(env, "t", "main");
          throw new Error("boom");
        },
      },
      { list: () => [], later: () => {}, protectedPids: () => [], ownPgid: () => -1 },
    );
    await expect(tool.execute()).rejects.toThrow("boom");
    expect(liveCmdIds().has(env.WOLFPACK_CMD!)).toBe(false);
    let during = false;
    const ok = reapAfterBash(
      {
        execute: async () => {
          tagEnv(env, "t", "main");
          during = liveCmdIds().has(env.WOLFPACK_CMD!);
        },
      },
      { list: () => [], later: () => {}, protectedPids: () => [], ownPgid: () => -1 },
    );
    await ok.execute();
    expect(during).toBe(true);
  });

  it("tags a command with the wolfd identity once set", () => {
    const env: Record<string, string | undefined> = {};
    const id = setWolfdIdentity();
    tagEnv(env, "t", "main");
    expect(env.WOLFPACK_WOLFD).toMatch(new RegExp(`^${id}:${process.pid}:\\S+$`));
  });
});

const tagged = (pid: number, cmdId: string): TaggedProc => ({
  pid,
  ppid: 1,
  pgid: pid,
  owner: "t/main",
  cmdId,
  keep: false,
  keepMark: "",
  treeMark: "",
  wolfd: "",
  cpu: 0,
  cpuTimeS: 0,
  elapsedS: 1,
  command: "x",
});
const safeDeps = { later: () => {}, protectedPids: () => [], ownPgid: () => -1 };

describe("shared listing", () => {
  it("answers callers that ask together with one listing, and a caller that asks while it runs with a fresh one", async () => {
    const reads: Array<{ hints: readonly string[] | undefined; done: (p: TaggedProc[]) => void }> = [];
    const list = shareListing((hints) => new Promise((done) => reads.push({ hints, done })));
    const a = list(["a"]);
    const b = list(["b"]);
    await new Promise((r) => setImmediate(r));
    expect(reads.map((r) => r.hints)).toEqual([["a", "b"]]);
    const late = list(["c"]); // its command ended after the running listing started
    const unhinted = list();
    await new Promise((r) => setImmediate(r));
    expect(reads).toHaveLength(1);
    reads[0]!.done([tagged(1, "a")]);
    expect([await a, await b]).toEqual([[tagged(1, "a")], [tagged(1, "a")]]);
    await new Promise((r) => setImmediate(r));
    expect(reads.map((r) => r.hints)).toEqual([["a", "b"], undefined]); // a caller without hints needs the whole listing
    reads[1]!.done([tagged(2, "c")]);
    expect([await late, await unhinted]).toEqual([[tagged(2, "c")], [tagged(2, "c")]]);
  });

  it("goes on after a failed listing", async () => {
    let n = 0;
    const list = shareListing(async () => {
      if (n++ === 0) throw new Error("ps failed");
      return [];
    });
    await expect(list()).rejects.toThrow("ps failed");
    await expect(list()).resolves.toEqual([]);
  });
});

describe("killTagged", () => {
  it("does not report a process whose signal failed", () => {
    const later: Array<() => void> = [];
    const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
      if (pid !== 7) throw Object.assign(new Error("kill"), { code: pid === 5 ? "ESRCH" : "EPERM" });
      return true;
    });
    try {
      const deps = { ...safeDeps, list: () => [tagged(5, "a"), tagged(6, "a"), tagged(7, "a")], later: (_ms: number, fn: () => void) => later.push(fn) };
      expect(killTagged(() => true, deps)).toEqual([7]);
    } finally {
      kill.mockRestore();
    }
  });
});

describe("reapCommands", () => {
  it("does not signal a pid that another process took between the listing and the signal", async () => {
    const signalled: number[] = [];
    await reapCommands(["old"], {
      ...safeDeps,
      look: async () => [tagged(5, "old"), tagged(6, "old")],
      list: () => [tagged(5, "someone-else"), tagged(6, "old")],
      signal: (pid) => signalled.push(pid),
    });
    expect(signalled).toEqual([6]);
  });

  it("does not take the blocking listing when nothing is left over", async () => {
    let blocking = 0;
    await reapCommands(["c"], { ...safeDeps, look: async () => [], list: () => (blocking++, []) });
    expect(blocking).toBe(0);
  });
});

describe("reapAfterBash while its listing runs", () => {
  it("keeps the command ids live until its leftovers are reaped, so a turn end leaves them to it", async () => {
    const env: Record<string, string | undefined> = {};
    let during = false;
    const tool = reapAfterBash(
      { execute: async () => tagEnv(env, "t", "main") },
      {
        ...safeDeps,
        list: () => [],
        look: async () => {
          during = liveCmdIds().has(env.WOLFPACK_CMD!);
          return [];
        },
      },
    );
    await tool.execute();
    expect(during).toBe(true);
    expect(liveCmdIds().has(env.WOLFPACK_CMD!)).toBe(false);
  });
});

describe("reapsSettled", () => {
  it("settles only after a finished bash call's reap has signalled", async () => {
    const env: Record<string, string | undefined> = {};
    const order: string[] = [];
    let answer!: () => void;
    const tool = reapAfterBash(
      { execute: async () => tagEnv(env, "t", "main") },
      {
        ...safeDeps,
        look: () => new Promise((done) => (answer = () => done([tagged(7, env.WOLFPACK_CMD!)]))),
        list: () => [tagged(7, env.WOLFPACK_CMD!)],
        signal: () => order.push("signal"),
      },
    );
    const call = tool.execute();
    await new Promise((r) => setImmediate(r));
    const settled = reapsSettled().then(() => order.push("settled"));
    await new Promise((r) => setImmediate(r));
    expect(order).toEqual([]);
    answer();
    await Promise.all([call, settled]);
    expect(order).toEqual(["signal", "settled"]);
  });
});

describe("scanProc", () => {
  it("reads every tagged process of a /proc tree, yielding to the event loop, and gives up after its time limit", async () => {
    const root = mkdtempSync(join(tmpdir(), "proc-"));
    try {
      writeFileSync(join(root, "uptime"), "20.0 1.0");
      for (let pid = 100; pid < 300; pid++) {
        mkdirSync(join(root, String(pid)));
        const environ = pid === 299 ? "WOLFPACK_CMD=old\0WOLFPACK_WOLFD=ab:1:gone\0" : "PATH=/bin\0";
        writeFileSync(join(root, String(pid), "environ"), environ);
        writeFileSync(join(root, String(pid), "stat"), `${pid} (x) S 1 ${pid} 1 0 -1 0 0 0 0 0 5 5 0 0 20 0 1 0 100 0 0`);
        writeFileSync(join(root, String(pid), "cmdline"), "node\0");
      }
      let turns = 0;
      let done = false;
      const spin = () => {
        turns++;
        if (!done) setImmediate(spin);
      };
      setImmediate(spin);
      const procs = await scanProc(root);
      done = true;
      expect(procs.map((p) => [p.pid, p.wolfd])).toEqual([[299, "ab:1:gone"]]);
      expect(turns).toBeGreaterThan(2);
      await expect(scanProc(root, -1)).rejects.toThrow("timed out");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
