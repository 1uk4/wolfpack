import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../../errors.js";
import { EXIT } from "../exit.js";
import { closedMessage, collectAgain, COLLECTED, collectedPrs, everHadPr, remoteOf, remoteTip, type Shared, shared } from "./collected.js";
import { openPr, restoreRunDelay, verifyProven, withClaimedRun } from "./finish.js";
import { flakeIds } from "./next.js";
import type { StartPort } from "./start.js";
import { type RunState, withLock, writeRun } from "./state.js";

const USAGE = "Usage: ci flake collect <id> --body <file>";
const OWN_PR = "open its own pull request from flake/<id> as usual";

const fail = (code: keyof typeof EXIT, message: string): CliError => new CliError(code, message, { exitCode: EXIT[code] });

function options(argv: string[]) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { body: { type: "string" } } });
  } catch {
    throw fail("usage", USAGE);
  }
  const [id = "", ...more] = parsed.positionals;
  const file = parsed.values.body;
  if (more.length || !/^[0-9a-f]{12}$/.test(id) || !file) throw fail("usage", USAGE);
  let body;
  try {
    body = readFileSync(file, "utf8").trimEnd();
  } catch (err) {
    throw fail("usage", `cannot read ${file}: ${(err as Error).message}`);
  }
  const ids = flakeIds(body);
  const others = ids.filter((other) => other !== id);
  if (others.length) throw fail("usage", `${file} names another flake: ${others.join(", ")}`);
  return { id, body: ids.length ? body : `${body}\n\nflake-id: ${id}` };
}

function pushOnto(port: StartPort, remote: string, tip: string, branch: string, range: string, again: string, record: (sha: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "flake-collect-"));
  const tree = join(dir, "tree");
  const at = (args: string[]): string => port.git(["-C", tree, ...args]);
  try {
    port.git(["worktree", "add", "--quiet", "--detach", tree, tip]);
    try {
      at(["cherry-pick", range]);
    } catch (err) {
      throw fail("error", `the fix conflicts with ${branch}: ${OWN_PR}. ${(err as Error).message}`);
    }
    record(at(["rev-parse", "HEAD"]).trim());
    try {
      at(["push", "--quiet", remote, `HEAD:refs/heads/${branch}`]);
    } catch (err) {
      throw fail("error", `could not push ${branch}, it may have moved or the push may have landed: ${again}. ${(err as Error).message}`);
    }
  } finally {
    try {
      port.git(["worktree", "remove", "--force", tree]);
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
}

function pushFix(port: StartPort, run: RunState, remote: string, target: string, head: string): string {
  const range = `${run.baseSha}..${head}`;
  if (port.git(["rev-list", "--merges", range]).trim()) throw fail("error", `the fix contains a merge commit: ${OWN_PR}`);

  const open = collectedPrs(port, target)[0];
  let branch: string;
  let tip: string | undefined;
  if (open) {
    branch = open.headRefName;
    tip = remoteTip(port, remote, branch);
    if (tip !== open.headRefOid) throw fail("error", `${branch} has moved since GitHub listed ${open.url}: ${OWN_PR}`);
  } else {
    const dated = `${COLLECTED}${port.now().toISOString().slice(0, 10)}`;
    branch = dated;
    for (let n = 2; remoteTip(port, remote, branch) || everHadPr(port, branch); n++) branch = `${dated}-${n}`;
    tip = remoteTip(port, remote, target);
    if (!tip) throw fail("error", `${remote} has no branch ${target}`);
  }
  port.git(["fetch", "--quiet", remote, `refs/heads/${open ? branch : target}`]);
  pushOnto(port, remote, tip!, branch, range, collectAgain(run.id), (sha) =>
    withLock(port.home, port.self, port.processStart, () => writeRun(port.home, { ...run, collected: { branch, sha, from: head } })),
  );
  return branch;
}

function addLine(port: StartPort, id: string, pr: { url: string; body: string }, body: string): void {
  if (!flakeIds(pr.body).includes(id)) port.gh(["pr", "edit", pr.url, "--body", `${pr.body.trimEnd()}\n\n---\n\n${body}`]);
}

function requireSameHead(run: RunState, head: string, found: NonNullable<Shared>): void {
  if (run.collected!.from === head) return;
  const where = found.pr?.url ?? run.collected!.branch;
  throw fail("error", `the fix was proven again since it was collected, and the earlier commit is still in ${where}: ${OWN_PR}`);
}

function describe(port: StartPort, id: string, target: string, branch: string, body: string): string {
  const open = collectedPrs(port, target).find((pr) => pr.headRefName === branch);
  if (!open) {
    const title = `Flaky test fixes (${branch.slice(COLLECTED.length)})`;
    return port.gh(["pr", "create", "--base", target, "--head", branch, "--title", title, "--body", body]).trim();
  }
  addLine(port, id, open, body);
  return open.url;
}

export async function runCollect(argv: string[], port: StartPort): Promise<void> {
  const { id, body } = options(argv);
  await withClaimedRun(port, id, "collect", async (run, dir) => {
    if (run.finished) throw fail("usage", `flake ${id} is already finished as ${run.outcome}`);
    await restoreRunDelay(port, run, dir);
    const { proof, head, target } = verifyProven(port, run);
    if (proof.flags?.length) throw fail("weakProof", `the proof has flags, so the fix keeps its own draft pull request: ${OWN_PR}`);
    const own = openPr(port, run.branch);
    if (own) throw fail("openPr", `${own.url} is already open from ${run.branch}`);
    const found = shared(port, run, target);
    if (found?.at === "closed") throw fail("error", closedMessage(found.pr));
    if (found) requireSameHead(run, head, found);
    if (found?.at === "merged") {
      addLine(port, id, found.pr, body);
      port.print(`${id} is already merged in ${found.pr.url}: finish as fixed`);
      return;
    }
    const branch = found ? run.collected!.branch : pushFix(port, run, remoteOf(port, run), target, head);
    const url = describe(port, id, target, branch, body);
    port.print(`collected ${id} into ${branch}\nPR: ${url}`);
  });
}
