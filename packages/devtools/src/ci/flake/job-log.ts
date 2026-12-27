/** One job's log from GitHub, read the same way by `flake scan` and `flake start`. */
import type { FlakePort } from "./port.js";

/** Some CLI versions refuse a log holding terminal escape sequences unless given a flag that older versions do not know. */
export function readJobLog(port: FlakePort, repo: string, jobId: number): string {
  const args = ["api", `repos/${repo}/actions/jobs/${jobId}/logs`];
  try {
    return port.gh(args);
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes("terminal escape sequences")) throw err;
    return port.gh([...args, "--allow-escape-sequences"]); // captured; parse.ts strips the sequences
  }
}
