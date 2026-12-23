import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LinkCmd } from "@wolfpack/protocol";
import { createCommandRunner } from "../router/commands.js";
import { createMacUpdate, detachedStarter, resolveNode } from "./mac-update.js";

let dir = "";
let calls: string[][] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mac-update-"));
  calls = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = () => join(dir, "auto-update", "run-now");
const exec =
  (loaded: boolean, kick = 0) =>
  async (argv: string[]) => {
    calls.push(argv);
    return { code: argv[0] === "print" ? (loaded ? 0 : 113) : kick, stdout: "" };
  };
const statusFile = () => join(dir, "auto-update", "status.json");
const mk = (e: ReturnType<typeof exec>, now = 1_000_000) =>
  createMacUpdate({ platform: "darwin", uid: 501, exec: e, runNowFile: file(), statusFile: statusFile(), now: () => now });

describe("Mac update.run", () => {
  it("is not offered off darwin or without a user id", () => {
    expect(createMacUpdate({ platform: "linux", uid: 501 })).toBeUndefined();
    expect(createMacUpdate({ platform: "darwin", uid: undefined, exec: exec(true) })).toBeUndefined();
  });

  it("answers update_busy while the updater status shows a unit updating, and starts nothing", async () => {
    mkdirSync(join(dir, "auto-update"), { recursive: true });
    writeFileSync(statusFile(), JSON.stringify({ units: { workerd: { state: "updating", startedAt: new Date(1_000_000 - 60_000).toISOString() } } }));
    expect(await mk(exec(true)).start()).toMatchObject({ ok: false, code: "update_busy" });
    expect(calls).toEqual([]);
    expect(existsSync(file())).toBe(false);
  });

  it("ignores an updating unit whose run died long ago", async () => {
    mkdirSync(join(dir, "auto-update"), { recursive: true });
    writeFileSync(statusFile(), JSON.stringify({ units: { workerd: { state: "updating", startedAt: new Date(1_000_000 - 3 * 3_600_000).toISOString() } } }));
    expect(await mk(exec(true)).start()).toEqual({ ok: true });
  });

  it("says there is no desktop session when launchctl print fails with a domain error", async () => {
    const noGui = async (argv: string[]) => ({ code: argv[0] === "print" ? 113 : 0, stdout: "Could not find domain for gui/501" });
    const r = await mk(noGui).start();
    expect(r).toMatchObject({ ok: false, code: "update_failed" });
    expect((r as { message: string }).message).toMatch(/signed in|desktop session/);
  });

  it("writes the run-now request, then kicks the updater agent (no -k)", async () => {
    const r = await mk(exec(true)).start();
    expect(r).toEqual({ ok: true });
    expect(readFileSync(file(), "utf8").trim()).toBe("1000000");
    expect(calls).toEqual([
      ["print", "gui/501/com.wolfpack.auto-update"],
      ["kickstart", "gui/501/com.wolfpack.auto-update"],
    ]);
  });

  it("reads the domain error from stderr too: no desktop session, even with a fallback available", async () => {
    const noGui = async (argv: string[]) => ({ code: argv[0] === "print" ? 113 : 0, stdout: "", stderr: "Could not find domain for gui/501" });
    const r = await createMacUpdate({
      platform: "darwin",
      uid: 501,
      exec: noGui,
      runNowFile: file(),
      statusFile: statusFile(),
      spawnDetached: () => true,
    })!.start();
    expect((r as { message: string }).message).toMatch(/signed in|desktop session/);
  });

  it("answers update_failed with a hint when the agent is not installed and STACK_RUNTIME is unset, and writes nothing", async () => {
    const r = await createMacUpdate({ platform: "darwin", uid: 501, exec: exec(false), runNowFile: file(), statusFile: statusFile(), env: {} })!.start();
    expect(r).toMatchObject({ ok: false, code: "update_failed" });
    expect(existsSync(file())).toBe(false);
  });

  it("kicks the launchd agent when installed, and otherwise starts a detached run; never both", async () => {
    let spawned = 0;
    const spawnDetached = () => (spawned++, true);
    const mkd = (e: ReturnType<typeof exec>) =>
      createMacUpdate({ platform: "darwin", uid: 501, exec: e, runNowFile: file(), statusFile: statusFile(), now: () => 1_000_000, spawnDetached });
    expect(await mkd(exec(true)).start()).toEqual({ ok: true });
    expect(spawned).toBe(0);
    calls = [];
    expect(await mkd(exec(false)).start()).toEqual({ ok: true });
    expect(spawned).toBe(1);
    expect(readFileSync(file(), "utf8").trim()).toBe("1000000"); // run-now stays the single entry for the detached run too
    expect(calls.some((c) => c[0] === "kickstart")).toBe(false);
  });

  it("removes the request when the kick fails, and keeps a fresh request instead of rewriting it", async () => {
    expect(await mk(exec(true, 1)).start()).toMatchObject({ ok: false, code: "update_failed" });
    expect(existsSync(file())).toBe(false);
    await mk(exec(true)).start();
    writeFileSync(file(), "1000000\n");
    await mk(exec(true), 1_030_000).start();
    expect(readFileSync(file(), "utf8").trim()).toBe("1000000"); // 30 s old: still fresh
  });

  it("is a command a Mac workerd advertises, and an overlapping second click is update_busy", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const slow = async (argv: string[]) => {
      if (argv[0] === "kickstart") await gate;
      return { code: 0, stdout: "" };
    };
    const runner = createCommandRunner({ macUpdate: mk(slow) });
    expect(runner.supported()).toContain("update.run");
    const cmd = { t: "cmd", id: "c-1", kind: "update.run", args: { component: "workerd" } } as LinkCmd;
    const first = runner.handle(cmd);
    await new Promise((r) => setTimeout(r, 10));
    expect(await runner.handle({ ...cmd, id: "c-2" } as LinkCmd)).toMatchObject({ ok: false, code: "update_busy" });
    release();
    expect(await first).toMatchObject({ ok: true });
  });
});

describe("detachedStarter", () => {
  const fakeNode = () => {
    const f = join(dir, "mynode");
    writeFileSync(f, "");
    return f;
  };
  it("pins WOLFPACK_NODE, and returns undefined with no node or no runtime", () => {
    expect(resolveNode({ WOLFPACK_NODE: fakeNode() }, "/Applications/Wolf.app/workerd")).toBe(join(dir, "mynode"));
    expect(resolveNode({ PATH: join(dir, "empty") }, "/Applications/Wolf.app/workerd", [])).toBeUndefined();
    expect(detachedStarter({ WOLFPACK_NODE: fakeNode() }, dir)).toBeUndefined(); // no STACK_RUNTIME
    expect(detachedStarter({ STACK_RUNTIME: dir, PATH: join(dir, "empty") }, dir, { execPath: "/x/workerd", fixedDirs: [] })).toBeUndefined(); // no node anywhere
  });
  it("starts the updater detached with only allowlisted env, logging to the log dir", () => {
    const seen: { cmd: string; args: string[]; opts: { detached?: boolean; env?: Record<string, string> } }[] = [];
    const spawnFn = ((cmd: string, args: string[], opts: never) => (seen.push({ cmd, args, opts }), { on() {}, unref() {} })) as never;
    const env = { WOLFPACK_NODE: fakeNode(), STACK_RUNTIME: dir, PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "sk-x", GITHUB_TOKEN: "t", WOLFPACK_HOME: "/w" };
    expect(detachedStarter(env, dir, { spawnFn })!()).toBe(true);
    expect(seen[0].cmd).toBe(join(dir, "mynode"));
    expect(seen[0].opts.detached).toBe(true);
    expect(Object.keys(seen[0].opts.env!).sort()).toEqual(["HOME", "PATH", "STACK_RUNTIME", "WOLFPACK_HOME", "WOLFPACK_NODE"]);
    expect(existsSync(join(dir, "auto-update-detached.log"))).toBe(true);
  });
});
