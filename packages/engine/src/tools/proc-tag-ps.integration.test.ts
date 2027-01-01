import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listTaggedAsync, reapAfterBash, reapCommands, tagEnv } from "./proc-tag.js";

const path = process.env.PATH;
let dir = "";
/** Puts a `ps` that runs `script` first on PATH. */
const fakePs = (script: string) => {
  dir = mkdtempSync(join(tmpdir(), "ps-"));
  writeFileSync(join(dir, "ps"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(dir, "ps"), 0o755);
  process.env.PATH = `${dir}${delimiter}${path}`;
};
afterEach(() => {
  process.env.PATH = path;
  rmSync(dir, { recursive: true, force: true });
});

const deps = { signal: () => {}, later: () => {}, protectedPids: () => [], ownPgid: () => -1 };
const bash = () =>
  reapAfterBash(
    {
      execute: async () => {
        tagEnv({}, "t", "main");
        return "ok";
      },
    },
    deps,
  );

// the real listing: /proc on Linux, ps on the Mac
describe("listing real processes", () => {
  const children: ChildProcess[] = [];
  afterEach(() => {
    for (const c of children.splice(0)) c.kill("SIGKILL");
  });
  const start = async (env: Record<string, string>) => {
    const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { detached: true, stdio: "ignore", env: { PATH: path, ...env } });
    children.push(c);
    await new Promise((r) => c.once("spawn", r));
    return c;
  };

  it("leaves the event loop running while it lists", async () => {
    let ran = false;
    setImmediate(() => (ran = true));
    await listTaggedAsync();
    expect(ran).toBe(true);
  });

  it("stops a finished command's tagged process, not a kept or a protected one", async () => {
    const cmd = `it${process.pid}${Date.now()}`;
    const env = { WOLFPACK_OWNER: "it/main", WOLFPACK_CMD: cmd };
    const left = await start(env);
    const kept = await start({ ...env, WOLFPACK_KEEP_TREE: "self" });
    const guarded = await start(env);
    const exited = new Promise((r) => left.once("exit", (_code, signal) => r(signal)));
    expect(await reapCommands([cmd], { protectedPids: () => [process.pid, guarded.pid!] })).toEqual([left.pid]);
    expect(await exited).toBe("SIGTERM");
    expect([kept.exitCode, kept.signalCode, guarded.exitCode, guarded.signalCode]).toEqual([null, null, null, null]);
  });
});

// Linux lists from /proc, not ps
describe.runIf(process.platform === "darwin")("listing processes with ps", () => {
  it("leaves the event loop running while a bash result waits for a slow ps", async () => {
    fakePs("exec /bin/sleep 0.3");
    let ran = false;
    setTimeout(() => (ran = true), 20);
    expect(await bash().execute()).toBe("ok");
    expect(ran).toBe(true);
  });

  it("returns the bash result when ps fails", async () => {
    fakePs("exit 1");
    await expect(bash().execute()).resolves.toBe("ok");
  });

  it("gives up on a ps that hangs", async () => {
    fakePs("exec /bin/sleep 20");
    await expect(listTaggedAsync(undefined, 200)).rejects.toThrow("ps timed out");
  });
});
