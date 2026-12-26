// Merge a PR into its working branch once CI is green and its text is privacy-clean (work-wolfpack-T6eMev5).
//   node scripts/merge-green.mjs <pr> [--repo owner/name] [--expect-base <branch>] [--no-wait]
// Waits for CI, reruns a failed check once when it is listed in the known-flakes list (then waits for the rerun), refuses
// on a red CI, on a term from the repo privacy denylist (plus the file named by WOLFPACK_PRIVATE_TERMS or its alias WOLFPACK_PRIVACY_DENYLIST, kept outside
// git) in a commit message, the PR title or body, on a base other than --expect-base, and always on a base of `stable`.
// Merges with a merge commit, pinned to the head commit it judged.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDenylist } from "./check-private-terms.mjs";

const PENDING = new Set(["IN_PROGRESS", "QUEUED", "PENDING", "WAITING"]);
const OK = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);
const RELEASE_BRANCH = "stable";
const POLL_MS = 30_000;
const MAX_POLLS = 80;
const WAITING_LINE_EVERY = 10; // polls: about 5 minutes
const RERUN_GRACE_POLLS = 3;

/** One name per line, `#` comments. */
export const parseFlakes = (text) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));

/** Labels of the rules that match any of the texts (never the pattern). */
export function privateHits(texts, rules) {
  const hits = new Set();
  for (const t of texts) for (const r of rules) if (r.re.test(t)) hits.add(r.label);
  return [...hits];
}

/** checks: [{name, state}]; rerun: names already rerun. Returns {action: "wait"|"rerun"|"merge"|"refuse", reason?, names?}. */
export function decide({ checks, base, expectBase, texts, rules, flakes, rerun = [] }) {
  if (base === RELEASE_BRANCH || expectBase === RELEASE_BRANCH)
    return { action: "refuse", reason: `${RELEASE_BRANCH} is never a merge target; the owner merges releases` };
  if (expectBase && base !== expectBase) return { action: "refuse", reason: `PR base is ${base}, expected ${expectBase}` };
  const hits = privateHits(texts, rules);
  if (hits.length) return { action: "refuse", reason: `private term in commit message, title or body (${hits.join(", ")})` };
  if (checks.length === 0 || checks.some((c) => PENDING.has(c.state))) return { action: "wait" };
  const bad = checks.filter((c) => !OK.has(c.state));
  if (bad.length === 0) return { action: "merge" };
  const retry = bad.filter((c) => flakes.includes(c.name) && !rerun.includes(c.name));
  if (retry.length === bad.length) return { action: "rerun", names: retry.map((c) => c.name) };
  return { action: "refuse", reason: `CI not green: ${bad.map((c) => `${c.name}:${c.state}`).join(", ")}` };
}

/** The real runner: never throws; `pr checks` exits 1 (failing, none) or 8 (pending) with valid output. */
const realGh = (args) => {
  const r = spawnSync("gh", args, { encoding: "utf8" });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

const parseJson = (text, fallback) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

const here = dirname(fileURLToPath(import.meta.url));
const realDeps = () => ({
  gh: realGh,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  log: (s) => console.log(s),
  err: (s) => console.error(s),
  env: process.env,
  read: (p) => (p && existsSync(p) ? readFileSync(p, "utf8") : ""),
  root: resolve(here, ".."),
});

/** Returns the exit code. Everything outside (the CLI runner, clock, files, output) comes in through deps. */
export async function main(argv, deps = realDeps()) {
  const { gh, sleep, log, err, env, read, root } = deps;
  let pr,
    repo,
    expectBase,
    wait = true;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--repo") repo = argv[++i];
    else if (argv[i] === "--expect-base") expectBase = argv[++i];
    else if (argv[i] === "--no-wait") wait = false;
    else if (!pr && /^\d+$/.test(argv[i])) pr = argv[i];
    else {
      err(`unknown argument: ${argv[i]}`);
      return 2;
    }
  }
  if (!pr) {
    err("usage: merge-green.mjs <pr> [--repo owner/name] [--expect-base <branch>] [--no-wait]");
    return 2;
  }
  const r = repo ? ["--repo", repo] : [];
  let rules;
  try {
    // Same variable as check-private-terms; WOLFPACK_PRIVACY_DENYLIST is an alias.
    rules = parseDenylist(`${read(resolve(root, ".github", "privacy-denylist.txt"))}\n${read(env.WOLFPACK_PRIVATE_TERMS || env.WOLFPACK_PRIVACY_DENYLIST)}`);
  } catch (e) {
    err(`#${pr} NOT merged: ${e instanceof Error ? e.message : "denylist unreadable"}`);
    return 1;
  }
  const flakes = parseFlakes(read(resolve(root, ".github", "known-flakes.txt")));
  const rerun = [];
  const awaiting = new Map(); // check name -> polls left before the old result is judged anyway
  const refuse = (why) => {
    err(`#${pr} NOT merged: ${why}`);
    return 1;
  };
  for (let n = 0; n < MAX_POLLS; n++) {
    const v = gh(["pr", "view", pr, ...r, "--json", "state,baseRefName,headRefName,headRefOid,title,body,commits"]);
    const view = v.status === 0 ? parseJson(v.stdout, undefined) : undefined;
    if (!view) return refuse(`could not read the PR (${v.stderr.trim() || "command failed"})`);
    if (view.state === "MERGED") {
      log(`#${pr} already merged`);
      return 0;
    }
    const c = gh(["pr", "checks", pr, ...r, "--json", "name,state,link"]);
    // gh older than 2.50 has no --json on `pr checks`: it exits 1 with an empty stdout, which would read as "no checks" forever.
    if (c.status !== 0 && c.stdout.trim() === "" && /unknown flag: --json/.test(c.stderr))
      return refuse(
        "this gh is too old for `gh pr checks --json` (needs gh 2.50 or newer; Debian ships 2.46). Upgrade gh, e.g. the release binary from github.com/cli/cli/releases into ~/.local/bin",
      );
    // Exit 0 (all green), 1 (failing or none) and 8 (pending) come with usable output; anything else is an auth or network error.
    if (![0, 1, 8].includes(c.status)) return refuse(`could not read the checks (exit ${c.status}: ${c.stderr.trim() || "command failed"})`);
    const checks = parseJson(c.stdout, []);
    if (awaiting.size) {
      for (const [name, left] of awaiting) {
        const c = checks.find((x) => x.name === name);
        if (!c || PENDING.has(c.state) || left <= 0) awaiting.delete(name);
        else awaiting.set(name, left - 1);
      }
      if (awaiting.size) {
        await sleep(POLL_MS);
        continue;
      }
    }
    const texts = [view.title, view.body, ...view.commits.map((c) => `${c.messageHeadline}\n${c.messageBody}`)];
    const d = decide({ checks, base: view.baseRefName, expectBase, texts, rules, flakes, rerun });
    if (d.action === "refuse") return refuse(d.reason);
    if (d.action === "merge") {
      log(`Merging #${pr} (${view.headRefName} → ${view.baseRefName})`);
      const m = gh(["pr", "merge", pr, ...r, "--merge", "--match-head-commit", view.headRefOid]);
      if (m.status !== 0) return refuse(`merge failed (${m.stderr.trim()})`);
      log(`#${pr} merged`);
      return 0;
    }
    if (d.action === "rerun") {
      const runs = new Set();
      for (const name of d.names) {
        const id = checks.find((c) => c.name === name)?.link?.match(/\/runs\/(\d+)/)?.[1];
        if (!id) return refuse(`could not rerun ${name}: no run id`);
        runs.add(id);
      }
      for (const id of runs) if (gh(["run", "rerun", id, "--failed", ...r]).status !== 0) return refuse(`could not rerun run ${id}`);
      for (const name of d.names) {
        rerun.push(name);
        awaiting.set(name, RERUN_GRACE_POLLS);
      }
      log(`#${pr} rerunning ${d.names.join(", ")} once`);
    }
    if (!wait) return refuse("CI not finished");
    if (n > 0 && n % WAITING_LINE_EVERY === 0) log(`#${pr} still waiting for CI (${(n * POLL_MS) / 60_000} min)`);
    await sleep(POLL_MS);
  }
  return refuse("CI did not finish in time");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`merge-green failed: ${e instanceof Error ? e.message : "unknown error"}`); // no stack: it could carry a term
      process.exit(1);
    },
  );
}
