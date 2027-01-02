/**
 * ci flake finish <id> --outcome <fixed|failed|parked> [--json] [--log <file>]
 * Ends a run: checks that nothing would be lost, logs the attempt, then removes the worktree and branch.
 * `fixed` needs a matching proof and a pushed open PR into the branch the run started from, never stable (a draft listing the flags, when the proof has any), or the open pull request of collected fixes that `collect` put it into; `failed` and `parked` first save to <home>/patches/ the diff, and the branch's commits as a git bundle.
 * Whenever a condition is unclear it refuses and keeps everything. Rerunning finishes what was left.
 */
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../../errors.js";
import { EXIT } from "../exit.js";
import { closedMessage, collectAgain, shared } from "./collected.js";
import { claimRun, restoreDelay } from "./delay.js";
import { appendRecords, type Attempt, readFlakeLog } from "./log.js";
import { flakeIds } from "./next.js";
import { flagBlock, type Proof, readProof } from "./proof.js";
import { packageRebuild, type StartPort } from "./start.js";
import { contentHash, listRuns, runDir, type RunState, withLock, writeRun } from "./state.js";

const USAGE = "Usage: ci flake finish <id> --outcome <fixed|failed|parked> [--json] [--log <file>]";

type Outcome = Attempt["outcome"];

const fail = (code: keyof typeof EXIT, message: string): CliError => new CliError(code, message, { exitCode: EXIT[code] });

function options(argv: string[], port: StartPort) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        outcome: { type: "string" },
        json: { type: "boolean", default: false },
        log: { type: "string", default: join(port.home, "log.jsonl") },
      },
    });
  } catch {
    throw fail("usage", USAGE);
  }
  const [id = "", ...more] = parsed.positionals;
  const { outcome, json, log } = parsed.values;
  if (more.length || !/^[0-9a-f]{12}$/.test(id) || (outcome !== "fixed" && outcome !== "failed" && outcome !== "parked")) throw fail("usage", USAGE);
  return { id, outcome: outcome as Outcome, json, log };
}

const real = (path: string): string => (existsSync(path) ? realpathSync(path) : path);
const toplevel = (port: StartPort, at: string[]): string => real(port.git([...at, "rev-parse", "--show-toplevel"]).trim());
const commonDir = (port: StartPort, at: string[]): string => real(port.git([...at, "rev-parse", "--path-format=absolute", "--git-common-dir"]).trim());
const treeOf = (port: StartPort, ref: string): string => port.git(["rev-parse", `${ref}^{tree}`]).trim();

function branchHead(port: StartPort, branch: string): string | undefined {
  try {
    return port.git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).trim();
  } catch {
    return undefined;
  }
}

/** The run's worktree must be this repository's own checkout of the run's branch. */
function requireWorktree(port: StartPort, run: RunState): void {
  const at = ["-C", run.worktree];
  if (toplevel(port, at) !== real(run.worktree)) throw fail("leftover", `not a git worktree: ${run.worktree}`);
  if (commonDir(port, at) !== commonDir(port, [])) throw fail("usage", `run finish from the repository that ${run.worktree} belongs to`);
  const branch = port.git([...at, "rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (branch !== run.branch) throw fail("leftover", `${run.worktree} is on ${branch}, not on ${run.branch}: nothing is removed`);
}

interface OpenPr {
  url: string;
  body: string;
  headRefOid: string;
  isCrossRepository: boolean;
  isDraft: boolean;
  baseRefName: string;
}

/** The open PR of this repository from the branch; a fork's branch of the same name is not ours. */
export function openPr(port: StartPort, branch: string): OpenPr | undefined {
  const out = port.gh(["pr", "list", "--state", "open", "--head", branch, "--json", "url,body,headRefOid,baseRefName,isCrossRepository,isDraft"]);
  return (JSON.parse(out) as OpenPr[]).find((pr) => !pr.isCrossRepository);
}

/** The description without HTML comments, which a reader of the PR does not see; a fenced block shows them as text. */
const shown = (body: string): string =>
  body.replace(/(^ {0,3}(~{3,}|`{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\2|(?![\s\S])))|<!--[\s\S]*?(?:-->|(?![\s\S]))/gm, (_, fenced?: string) => fenced ?? "");

/** A proof with flags needs a draft PR whose description lists each one; line breaks and spacing do not matter. */
function requireFlagsListed(pr: OpenPr, flags: string[]): void {
  if (!flags.length) return;
  const flat = (text: string): string => text.replace(/\s+/g, " ");
  const body = flat(shown(pr.body));
  const missing = flags.filter((f) => !body.includes(flat(f)));
  const wrong = [...(pr.isDraft ? [] : ["it is not a draft"]), ...(missing.length ? [`its description lacks:\n${flagBlock(missing)}`] : [])];
  if (wrong.length) throw fail("weakProof", `the proof has flags, and ${pr.url} does not show them: ${wrong.join("; ")}`);
}

/** What has been checked or saved before the run may be closed. */
interface Verified {
  /** The content that is safe to remove. */
  saved?: string | undefined;
  /** The branch's commit when it was checked. */
  head?: string | undefined;
  pr?: string | undefined;
  patch?: string | undefined;
  commits?: string | undefined;
}

export function verifyProven(port: StartPort, run: RunState): { proof: Proof; head: string; target: string } {
  if (!existsSync(run.worktree)) throw fail("error", `the worktree is gone: ${run.worktree}`);
  requireWorktree(port, run);
  const target = run.baseBranch;
  if (!target) throw fail("error", `flake ${run.id} records no branch it started from (--base was not a remote-tracking ref): it cannot finish as fixed`);
  if (target === "stable") throw fail("error", "a flake fix is never merged into stable: it cannot finish as fixed");
  const at = ["-C", run.worktree];
  const proof = readProof(runDir(port.home, run.id));
  if (!proof) throw fail("weakProof", `no valid proof: run ci flake prove ${run.id}`);
  if (proof.id !== run.id || proof.baseSha !== run.baseSha || proof.tree !== contentHash(port.git, run.worktree))
    throw fail("weakProof", `the proof is not of what is in ${run.worktree}: run ci flake prove ${run.id} again`);
  if (port.git([...at, "status", "--porcelain", "--untracked-files=all"]) !== "") throw fail("leftover", `uncommitted changes in ${run.worktree}`);
  const head = port.git([...at, "rev-parse", "HEAD"]).trim();
  if (treeOf(port, head) !== proof.tree) throw fail("weakProof", `HEAD of ${run.worktree} is not what was proven`);
  return { proof, head, target };
}

function verifyFixed(port: StartPort, run: RunState): Verified {
  const { proof, head, target } = verifyProven(port, run);
  const pr = openPr(port, run.branch);
  const found = !pr && !proof.flags?.length ? shared(port, run, target) : undefined;
  if (found?.at === "closed") throw fail("error", closedMessage(found.pr));
  const collected = run.collected?.from === head ? found?.pr : undefined;
  if (collected) {
    if (!flakeIds(collected.body).includes(run.id))
      throw fail("error", `${collected.url} has no line "flake-id: ${run.id}" in its description: ${collectAgain(run.id)}`);
    if (port.git(["rev-list", "--count", head, "--not", "--remotes"]).trim() !== "0") throw fail("leftover", `push ${run.branch} first`);
    return { saved: proof.tree, head, pr: collected.url };
  }
  if (!pr) throw fail("error", `no open PR from ${run.branch}${run.collected ? `: ${collectAgain(run.id)}` : ""}`);
  if (pr.baseRefName !== target) throw fail("error", `${pr.url} goes into ${pr.baseRefName}, not ${target}`);
  if (!flakeIds(pr.body).includes(run.id)) throw fail("error", `${pr.url} has no line "flake-id: ${run.id}" in its description`);
  if (pr.headRefOid !== head) throw fail("leftover", `${pr.url} is not at ${head}: push the branch first`);
  requireFlagsListed(pr, proof.flags ?? []);
  return { saved: proof.tree, head, pr: pr.url };
}

function savePath(port: StartPort, run: RunState, extension: string): string {
  const dir = join(port.home, "patches");
  mkdirSync(dir, { recursive: true });
  return join(dir, `${run.id}-${port.now().toISOString().replace(/[:.]/g, "-")}.${extension}`);
}

const commitsBeyondBase = (port: StartPort, run: RunState, head: string): boolean =>
  port.git(["rev-list", "--count", `${run.baseSha}..${head}`]).trim() !== "0";

/** The branch's own commits: the patch holds only the content, which may have dropped or changed what was committed. */
function saveCommits(port: StartPort, run: RunState): string {
  const bundle = savePath(port, run, "bundle");
  // A bundle, not a mailbox: it keeps merges and empty commits. `git bundle unbundle <file>` restores them.
  try {
    port.git(["bundle", "create", bundle, `refs/heads/${run.branch}`, `^${run.baseSha}`]);
  } catch (err) {
    throw fail("leftover", `could not save the commits of ${run.branch}, nothing is removed: ${(err as Error).message}`);
  }
  if (!existsSync(bundle) || !statSync(bundle).size) throw fail("leftover", `could not save the commits to ${bundle}: nothing is removed`);
  return bundle;
}

/** The diff from the base to the content, as a patch outside the run directory, which a later `start` removes. */
function savePatch(port: StartPort, run: RunState, tree: string): string {
  const patch = savePath(port, run, "patch");
  // Plumbing, so no diff setting of the user's can make the patch one that does not apply.
  port.git(["diff-tree", "-r", "-p", "--binary", `--output=${patch}`, run.baseSha, tree]);
  if (!existsSync(patch) || !statSync(patch).size) throw fail("error", `could not save the changes to ${patch}: nothing is removed`);
  return patch;
}

function verifyGivenUp(port: StartPort, run: RunState): Verified {
  const head = branchHead(port, run.branch);
  const exists = existsSync(run.worktree);
  if (exists) requireWorktree(port, run);
  const pr = openPr(port, run.branch);
  if (pr) throw fail("openPr", `${pr.url} is open from ${run.branch}: close it, or finish as fixed`);
  const found = run.baseBranch ? shared(port, run, run.baseBranch) : undefined;
  if (found?.at === "open" || found?.at === "merged")
    throw fail("openPr", `the fix is in ${found.pr.url}: ${flakeIds(found.pr.body).includes(run.id) ? "finish as fixed" : collectAgain(run.id)}`);
  const saved = exists ? contentHash(port.git, run.worktree) : head && treeOf(port, head);
  const patch = saved && saved !== treeOf(port, run.baseSha) ? savePatch(port, run, saved) : undefined;
  const commits = head && commitsBeyondBase(port, run, head) ? saveCommits(port, run) : undefined;
  return { saved, head, patch, commits };
}

/** Logs the attempt once per run, however often finish is rerun. */
function record(port: StartPort, log: string, run: RunState, outcome: Outcome): void {
  const logged = readFlakeLog(port, log).attempts.find((a) => a.testId === run.id && Date.parse(a.date) >= Date.parse(run.createdAt));
  if (logged && logged.outcome !== outcome) throw fail("usage", `this run is already logged as ${logged.outcome}: finish with --outcome ${logged.outcome}`);
  if (!logged) appendRecords(port, log, [{ type: "attempt", testId: run.id, date: port.now().toISOString(), outcome }]);
}

/** Removes the worktree and branch, after checking both, so a refusal keeps both. */
function remove(port: StartPort, run: RunState, rerun: boolean): void {
  const fixed = run.outcome === "fixed";
  const exists = existsSync(run.worktree);
  const head = branchHead(port, run.branch);
  const changed = (): CliError => fail("leftover", `${run.branch} has work that finish did not check or save: nothing is removed`);
  if (exists) {
    requireWorktree(port, run);
    if (contentHash(port.git, run.worktree) !== run.saved) throw changed();
  }
  if (head) {
    // A fix is kept by its commits being pushed; a given-up one by the bundle of its commits.
    if (fixed && rerun && port.git(["rev-list", "--count", head, "--not", "--remotes"]).trim() !== "0") throw changed();
    if (!fixed && commitsBeyondBase(port, run, head) && (head !== run.head || !run.commits || !existsSync(run.commits))) throw changed();
  }
  // Without --force for a fix: git itself refuses a worktree with changes. A given-up one is in the patch.
  if (exists) port.git(["worktree", "remove", ...(fixed ? [] : ["--force"]), run.worktree]);
  else {
    try {
      port.git(["worktree", "remove", "--force", run.worktree]);
    } catch {
      // git no longer knows it
    }
  }
  if (head) port.git(["branch", "-D", run.branch]);
}

const findRun = (port: StartPort, id: string): RunState | undefined => listRuns(port.home).find((r) => r.id === id)?.run;

export async function withClaimedRun(port: StartPort, id: string, command: string, fn: (run: RunState, dir: string) => Promise<void>): Promise<void> {
  const find = (): RunState | undefined => findRun(port, id);
  const found = find();
  if (!found) throw fail("usage", `no run for flake ${id}`);
  const dir = runDir(port.home, found.id);
  // `start` writes exactly these; anything else is not ours to delete.
  if (found.id !== id || found.worktree !== join(dir, "worktree") || found.branch !== `flake/${id}`)
    throw fail("leftover", `unexpected worktree or branch in ${join(dir, "state.json")}: nothing is removed`);
  if (toplevel(port, []) === real(found.worktree)) throw fail("usage", `run ${command} from outside ${found.worktree}`);

  const release = withLock(port.home, port.self, port.processStart, () => {
    const now = find();
    if (now?.status === "starting" && port.processStart(now.pid) === now.pidStart) throw fail("busy", `flake ${id} is still being set up`);
    return claimRun(dir, port.self, port.processStart);
  });
  try {
    await fn(find()!, dir);
  } finally {
    release();
  }
}

export async function restoreRunDelay(port: StartPort, run: RunState, dir: string): Promise<void> {
  const rebuild = packageRebuild(port, run);
  // A broken fix may not build; its worktree is about to go, and `prove` builds everything anyway.
  await restoreDelay(dir, run.worktree, (pkg) => rebuild(pkg).catch((err: Error) => port.warn(err.message)), port.warn);
}

export async function runFinish(argv: string[], port: StartPort): Promise<void> {
  const opts = options(argv, port);
  const find = (): RunState | undefined => findRun(port, opts.id);
  await withClaimedRun(port, opts.id, "finish", async (run, dir) => {
    if (run.finished && run.outcome !== opts.outcome) throw fail("usage", `flake ${run.id} is already finished as ${run.outcome}`);
    let verified: Verified | undefined;
    if (!run.finished) {
      await restoreRunDelay(port, run, dir);
      verified = opts.outcome === "fixed" ? verifyFixed(port, run) : verifyGivenUp(port, run);
    }
    const done = withLock(port.home, port.self, port.processStart, (): RunState => {
      let state = find();
      if (state?.createdAt !== run.createdAt) throw fail("busy", `the run of flake ${opts.id} was replaced while finishing`);
      if (verified) {
        if (branchHead(port, state.branch) !== verified.head) throw fail("leftover", `${state.branch} moved while finishing: nothing is removed`);
        record(port, opts.log, state, opts.outcome);
        state = { ...state, ...verified, finished: port.now().toISOString(), outcome: opts.outcome };
        writeRun(port.home, state);
      }
      remove(port, state, !verified);
      return state;
    });
    const { id, outcome, pr, patch, commits } = done;
    port.print(
      opts.json
        ? JSON.stringify({ id, outcome, pr, patch, commits })
        : [`finished ${id}: ${outcome}`, ...(pr ? [`PR: ${pr}`] : []), ...(patch ? [`patch: ${patch}`] : []), ...(commits ? [`commits: ${commits}`] : [])].join(
            "\n",
          ),
    );
  });
}
