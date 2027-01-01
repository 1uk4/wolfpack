import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { realKill } from "./runaway-watchdog.js";

const PS_TAKES_MS = 15_000;

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync: (_file: string, args: string[], opts: { timeout?: number }) => {
    if (PS_TAKES_MS > (opts.timeout ?? Infinity)) throw new Error("ETIMEDOUT");
    return `  4242 1 4242 00:05 99.0 0:05.00 node loop${args.includes("-E") ? " WOLFPACK_CMD=c1" : ""}\n`;
  },
}));

const platform = process.platform;
const listsWithPs = "darwin";
beforeEach(() => void Object.defineProperty(process, "platform", { value: listsWithPs }));
afterEach(() => void Object.defineProperty(process, "platform", { value: platform }));

it("signals a runaway although the listing before the signal takes 15 s", () => {
  const runaway = {
    pid: 4242,
    ppid: 1,
    pgid: 4242,
    owner: "",
    cmdId: "c1",
    keep: false,
    keepMark: "",
    treeMark: "",
    wolfd: "",
    cpu: 99,
    cpuTimeS: 5,
    elapsedS: 5,
    command: "node loop",
  };
  const signalled: number[] = [];
  const killed = realKill([runaway], { signal: (pid) => signalled.push(pid) > 0, later: () => {}, protectedPids: () => [], ownPgid: () => -1 });
  expect(killed).toEqual([4242]);
  expect(signalled).toEqual([4242]);
});
