/**
 * wolfpack-dev flake scan|next
 * Wires gh, git, the flake log and the clock into runFlake (flake/flake.ts), which holds the behaviour.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "../errors.js";
import { runFlake } from "../flake/flake.js";

function run(cmd: "gh" | "git", args: string[], cwd?: string): string {
  try {
    return execFileSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === "ENOENT") throw new CliError(cmd, `${cmd} is not installed`);
    const why = e.stderr?.trim().split("\n").slice(0, 3).join(" ") || e.message;
    throw new CliError(cmd, `${cmd} ${args[0]} failed: ${why}`);
  }
}

export function flakeCmd(argv: string[]): number {
  const root = run("git", ["rev-parse", "--show-toplevel"]).trim();
  runFlake(argv, {
    gh: (args) => run("gh", args, root),
    git: (args) => run("git", args, root),
    exists: (file) => existsSync(join(root, file)),
    readLog: (path) => (existsSync(path) ? readFileSync(path, "utf8") : ""),
    appendLog: (path, text) => {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, text);
    },
    now: () => new Date(),
    print: (text) => console.log(text),
    warn: (text) => console.error(`warning: ${text}`),
  });
  return 0;
}
