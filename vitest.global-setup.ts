import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
// @ts-expect-error plain .mjs helper, no types
import { queueGateError } from "./scripts/test-queue-gate.mjs";

// Short on purpose: unix socket paths are capped at 104 bytes on macOS.
const RUN_FOLDER = /^wpt-(\d+)-[A-Za-z0-9]{6}$/;
const TEMP_VARS = ["TMPDIR", "TMP", "TEMP"];

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

const remove = (dir: string) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (e) {
    console.warn(`test temp folder not removed: ${(e as Error).message}`);
  }
};

function sweep(root: string): void {
  for (const name of readdirSync(root)) {
    const pid = RUN_FOLDER.exec(name)?.[1];
    if (!pid || running(Number(pid))) continue;
    try {
      const s = lstatSync(join(root, name));
      const mine = !process.getuid || s.uid === process.getuid();
      if (s.isDirectory() && mine && Date.now() - s.mtimeMs > 86_400_000) remove(join(root, name));
    } catch {}
  }
}

/** Refuses agent runs that bypass `wolfpack run test`; gives the run one temp folder, removed at teardown, or first thing on exit. */
export default function setup(): (() => void) | undefined {
  const msg = queueGateError(process.env);
  if (msg) throw new Error(msg);

  const current = tmpdir();
  const outer = RUN_FOLDER.exec(basename(current))?.[1];
  if (Number(outer) === process.pid) return undefined;
  const root = outer ? dirname(current) : current;
  let own: string;
  try {
    sweep(root);
    own = mkdtempSync(join(root, `wpt-${process.pid}-`));
  } catch (e) {
    console.warn(`no test temp folder: ${(e as Error).message}`);
    return undefined;
  }
  const before = TEMP_VARS.map((k) => [k, process.env[k]] as const);
  for (const k of TEMP_VARS) process.env[k] = own;
  const onExit = () => remove(own);
  process.prependOnceListener("exit", onExit);
  return () => {
    process.off("exit", onExit);
    for (const [k, v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    remove(own);
  };
}
