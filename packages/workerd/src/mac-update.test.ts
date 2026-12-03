import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LinkCmd } from "@wolfpack/protocol";
import { createCommandRunner } from "./commands.js";
import { createMacUpdate } from "./mac-update.js";

let dir = "";
let calls: string[][] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mac-update-"));
  calls = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = () => join(dir, "auto-update", "run-now");
const exec = (loaded: boolean, kick = 0) => async (argv: string[]) => {
  calls.push(argv);
  return { code: argv[0] === "print" ? (loaded ? 0 : 113) : kick, stdout: "" };
};
const mk = (e: ReturnType<typeof exec>, now = 1_000_000) => createMacUpdate({ platform: "darwin", uid: 501, exec: e, runNowFile: file(), now: () => now });

describe("Mac update.run", () => {
  it("writes the run-now request, then kicks the updater agent (no -k)", async () => {
    const r = await mk(exec(true)).start();
    expect(r).toEqual({ ok: true });
    expect(readFileSync(file(), "utf8").trim()).toBe("1000000");
    expect(calls).toEqual([["print", "gui/501/com.wolfpack.auto-update"], ["kickstart", "gui/501/com.wolfpack.auto-update"]]);
  });

  it("answers update_failed with a hint when the agent is not installed, and writes nothing", async () => {
    const r = await mk(exec(false)).start();
    expect(r).toMatchObject({ ok: false, code: "update_failed" });
    expect(existsSync(file())).toBe(false);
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
    const slow = async (argv: string[]) => { if (argv[0] === "kickstart") await gate; return { code: 0, stdout: "" }; };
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
