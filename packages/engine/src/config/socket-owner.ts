import { execFile } from "node:child_process";

export interface SocketHost {
  platform: NodeJS.Platform;
  run: (
    file: string,
    args: string[],
    options: { timeout: number; killSignal: NodeJS.Signals },
    done: (error: { code?: unknown } | null, stdout: string, stderr: string) => void,
  ) => void;
}

const thisHost: SocketHost = {
  platform: process.platform,
  run: (file, args, options, done) => void execFile(file, args, options, (error, stdout, stderr) => done(error, String(stdout), String(stderr))),
};

export function refusedSocket(path: string, host: SocketHost = thisHost): Promise<{ gone: boolean; pids: string[] }> {
  if (host.platform !== "darwin") return Promise.resolve({ gone: true, pids: [] });
  return new Promise((resolve) => {
    host.run("/usr/sbin/lsof", ["-w", "-t", path], { timeout: 2000, killSignal: "SIGKILL" }, (error, stdout, stderr) => {
      const pids = error ? [] : stdout.split("\n").filter((line) => /^\d+$/.test(line));
      resolve({ gone: error?.code === 1 && !stdout && !stderr, pids });
    });
  });
}
