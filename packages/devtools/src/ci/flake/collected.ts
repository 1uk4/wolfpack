import { CliError } from "../../errors.js";
import { EXIT } from "../exit.js";
import type { StartPort } from "./start.js";
import type { RunState } from "./state.js";

export const COLLECTED = "flake/collected-";

export const collectAgain = (id: string): string => `run \`ci flake collect ${id} --body <file>\` again`;

export interface SharedPr {
  url: string;
  body: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  isCrossRepository: boolean;
  state: "OPEN" | "MERGED" | "CLOSED";
}

function list(port: StartPort, query: string[]): SharedPr[] {
  const fields = "url,body,headRefName,headRefOid,baseRefName,isCrossRepository,state";
  const out = port.gh(["pr", "list", ...query, "--limit", "200", "--json", fields]);
  return (JSON.parse(out) as SharedPr[]).filter((pr) => !pr.isCrossRepository);
}

export const collectedPrs = (port: StartPort, target: string): SharedPr[] =>
  list(port, ["--state", "open", "--base", target]).filter((pr) => pr.baseRefName === target && pr.headRefName.startsWith(COLLECTED));

export const everHadPr = (port: StartPort, branch: string): boolean => list(port, ["--state", "all", "--head", branch]).length > 0;

export function remoteOf(port: StartPort, run: RunState): string {
  const full = port.git(["rev-parse", "--symbolic-full-name", run.base]).trim();
  const remote = port
    .git(["remote"])
    .split("\n")
    .find((r) => r && full.startsWith(`refs/remotes/${r}/`));
  if (!remote) throw new CliError("error", `${run.base} is not a remote-tracking ref`, { exitCode: EXIT.error });
  return remote;
}

export function remoteTip(port: StartPort, remote: string, branch: string): string | undefined {
  return port.git(["ls-remote", remote, `refs/heads/${branch}`]).split("\t")[0] || undefined;
}

function contains(port: StartPort, remote: string, branch: string, sha: string): boolean {
  const tip = remoteTip(port, remote, branch);
  if (!tip) return false;
  port.git(["fetch", "--quiet", remote, `refs/heads/${branch}`]);
  try {
    port.git(["merge-base", "--is-ancestor", sha, tip]);
    return true;
  } catch {
    return false;
  }
}

export type Shared = { at: "open" | "merged" | "closed"; pr: SharedPr } | { at: "pushed"; pr?: undefined } | undefined;

export function shared(port: StartPort, run: RunState, target: string): Shared {
  const done = run.collected;
  if (!done) return undefined;
  const prs = list(port, ["--state", "all", "--base", target, "--head", done.branch]);
  const remote = remoteOf(port, run);
  const merged = prs.find((pr) => pr.state === "MERGED");
  if (merged && contains(port, remote, target, done.sha)) return { at: "merged", pr: merged };
  const arrived = contains(port, remote, done.branch, done.sha);
  const open = prs.find((pr) => pr.state === "OPEN");
  if (open) return arrived ? { at: "open", pr: open } : undefined;
  const closed = prs.find((pr) => pr.state === "CLOSED");
  if (closed && (arrived || !remoteTip(port, remote, done.branch))) return { at: "closed", pr: closed };
  return arrived ? { at: "pushed" } : undefined;
}

export const closedMessage = (pr: SharedPr): string => `the shared pull request ${pr.url} was closed without merging: finish as failed`;
