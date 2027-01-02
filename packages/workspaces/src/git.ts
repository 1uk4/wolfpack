import { execFile, execFileSync, type ChildProcess } from "node:child_process";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
  /** git did not exit by itself (spawn error, signal, output too large); `code` is then 1. */
  failed?: boolean;
}

let gitCommand = "git";
/** Test seam: the git executable every call here runs. Returns the previous one. */
export function setGitCommand(cmd: string): string {
  const prev = gitCommand;
  gitCommand = cmd;
  return prev;
}

/** Run git with an argv array (never a shell string). Resolves with the exit code instead of throwing. */
export function git(cwd: string, args: string[], env?: Record<string, string>): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      gitCommand,
      args,
      { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", ...env }, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (!err) return resolve({ code: 0, stdout, stderr });
        const failed = typeof (err as { code?: unknown }).code !== "number";
        const code = failed ? 1 : (err as { code: number }).code;
        resolve({ code, failed, stdout: stdout ?? "", stderr: stderr || String(err.message) });
      },
    );
  });
}

export const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

/** Run git and return trimmed stdout; throws with git's stderr on failure. */
export async function gitOk(cwd: string, args: string[]): Promise<string> {
  const r = await git(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

export interface GitRunOptions {
  /** Default 16 MB. */
  maxBuffer?: number;
  /** Kill the command after this long; the result code is then 124. */
  timeoutMs?: number;
  killSignal?: NodeJS.Signals;
  /** Pass `-c core.quotePath=false` so paths come back unescaped. */
  quotePathOff?: boolean;
  /** Set GIT_OPTIONAL_LOCKS=0 so read-only commands never take the index lock. */
  noOptionalLocks?: boolean;
  /** Set LC_ALL=C for parseable messages. */
  lcAll?: boolean;
  /** Written to stdin, then stdin is closed. */
  input?: string;
  /** Called with the child process, so a caller can kill what is still running. */
  onChild?: (child: ChildProcess, done: Promise<void>) => void;
}
export interface GitRawResult {
  code: number;
  stdout: Buffer;
  stderr: string;
  /** Output went over maxBuffer. */ overflow?: boolean;
}

function rawEnv(o: GitRunOptions): NodeJS.ProcessEnv {
  return { ...process.env, GIT_TERMINAL_PROMPT: "0", ...(o.lcAll ? { LC_ALL: "C" } : {}), ...(o.noOptionalLocks ? { GIT_OPTIONAL_LOCKS: "0" } : {}) };
}

/** The one async git runner behind the wolfd git views: Buffer output, optional timeout/kill, never throws. */
export function gitRaw(cwd: string, args: string[], o: GitRunOptions = {}): Promise<GitRawResult> {
  return new Promise((resolve) => {
    let finish!: () => void;
    const done = new Promise<void>((r) => {
      finish = r;
    });
    const child = execFile(
      gitCommand,
      [...(o.quotePathOff ? ["-c", "core.quotePath=false"] : []), ...args],
      {
        cwd,
        encoding: "buffer",
        maxBuffer: o.maxBuffer ?? 16 * 1024 * 1024,
        env: rawEnv(o),
        ...(o.timeoutMs !== undefined ? { timeout: o.timeoutMs } : {}),
        ...(o.killSignal ? { killSignal: o.killSignal } : {}),
      },
      (err, stdout, stderr) => {
        finish();
        const e = err as { code?: unknown; killed?: boolean } | null;
        const code = !e ? 0 : e.killed ? 124 : typeof e.code === "number" ? e.code : 1;
        resolve({
          code,
          stdout: stdout ?? Buffer.alloc(0),
          stderr: stderr ? stderr.toString("utf8") : "",
          ...((err as { code?: unknown } | null)?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? { overflow: true } : {}),
        });
      },
    );
    o.onChild?.(child, done);
    if (o.input !== undefined) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(o.input);
    }
  });
}

/** Synchronous git for startup paths. Returns trimmed stdout, or undefined on any failure. */
export function gitSync(cwd: string, args: string[]): string | undefined {
  try {
    return execFileSync(gitCommand, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}
