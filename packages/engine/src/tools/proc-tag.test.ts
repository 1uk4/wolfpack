import { describe, expect, it } from "vitest";
import { liveCmdIds, parseProc, parsePs, reapAfterBash, setWolfdIdentity, tagEnv, type TaggedProc } from "./proc-tag.js";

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
