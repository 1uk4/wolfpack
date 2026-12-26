// Moves changes between the private repo (this one) and the public repo (work-wolfpack-uCbgNTe). Local only: it creates
// branches and commits and prints the push / gh commands. It never pushes and never names a remote.
//   node packages/devtools/src/public-sync/public-sync.mjs import <public-ref> [--base <branch>] [--range a..b] [--pr <n>]
//   node packages/devtools/src/public-sync/public-sync.mjs export <private-ref> --message <msg> (--public-branch <b> | --initial) [--denylist <f>] [--dry-run]
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDenylist } from "../../../../scripts/check-private-terms.mjs";
import { isExcluded, parseExcludeList } from "../../../../scripts/public-export.mjs";

const HELP = `public-sync: move changes between the private and the public repo (local only, never pushes).

  import <public-ref> --base <branch> (or WOLFPACK_PRIVATE_BASE) [--range a..b] [--pr <n>] [--subject <s>]
      Applies a public PR (the diff of <public-ref> against its first parent, or --range) on a new branch
      public-pr/<short> cut from --base. Fetch the PR first, then import it:
        git fetch <public-remote> pull/<n>/head:public-pr-<n>
        node packages/devtools/src/public-sync/public-sync.mjs import public-pr-<n> --pr <n>
  export <private-ref> --message <msg> (--public-branch <local branch tracking public main> | --initial)
         (--author-name <n> --author-email <e> | --use-git-identity)
         [--denylist .github/privacy-denylist.txt] [--dry-run]
      Builds the public tree of <private-ref>, runs the privacy check on it and commits it on top of the public branch
      (--initial: a root commit on the new branch public-initial). Set WOLFPACK_PUBLIC_REMOTE to get the push command
      with your remote filled in.
`;

function git(cwd, args, opts = {}) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...opts });
}

function parseArgs(argv) {
  const pos = [];
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run" || a === "--initial" || a === "--use-git-identity" || a === "--help") o[a.slice(2)] = true;
    else if (a.startsWith("--")) {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      o[a.slice(2)] = argv[++i];
    } else pos.push(a);
  }
  return { pos, o };
}

const ZERO = "0".repeat(40);
const AI = /\b(claude|anthropic|copilot|codex|openai|chatgpt|gpt-\d|noreply@anthropic)\b|🤖/i;

function resolveCommit(root, ref) {
  if (!ref || ref.startsWith("-")) throw new Error(`bad ref: ${ref}`);
  try {
    return git(root, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], { stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    throw new Error(`cannot resolve ${ref} to a commit`);
  }
}

export function importPublic(root, ref, o = {}) {
  const base = o.base || process.env.WOLFPACK_PRIVATE_BASE;
  if (!base) throw new Error("no base branch: pass --base <branch> or set WOLFPACK_PRIVATE_BASE");
  if (base.startsWith("-")) throw new Error(`bad base: ${base}`);
  const exclude = parseExcludeList(readFileSync(join(root, "public-export.exclude"), "utf8"));
  let from;
  let to;
  if (o.range) {
    if (o.range.includes("...")) throw new Error("only a..b ranges are supported, not a...b");
    const parts = o.range.split("..");
    if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error(`bad range: ${o.range} (use a..b)`);
    from = resolveCommit(root, parts[0]);
    to = resolveCommit(root, parts[1]);
  } else {
    to = resolveCommit(root, ref);
    try {
      from = resolveCommit(root, `${to}^1`);
    } catch {
      throw new Error(`${ref} has no parent commit; pass --range a..b`);
    }
  }
  const range = `${from}..${to}`;
  const diff = git(root, ["diff", "--binary", "--no-renames", from, to], { encoding: null });
  const touched = git(root, ["diff", "--name-only", "--no-renames", "-z", from, to]).split("\0").filter(Boolean);
  const bad = touched.filter((f) => isExcluded(f, exclude));
  if (bad.length) throw new Error(`public change touches private paths: ${bad.join(", ")}`);
  if (!diff.length) throw new Error("the public change is empty");
  const log = git(root, ["log", "--no-merges", "--reverse", "--format=%an <%ae>%x09%s", "--end-of-options", range]).trim();
  if (!log) throw new Error(`no commits in ${range}`);
  const commits = log.split("\n");
  const authors = [...new Set(commits.map((c) => c.split("\t")[0]))];
  const subject = (o.subject || git(root, ["log", "-1", "--no-merges", "--format=%s", "--end-of-options", range]).trim()).trim();
  const short = git(root, ["rev-parse", "--short", to]).trim();
  const label = o.pr || short;
  const branch = `public-pr/${o.pr ? `pr-${o.pr}` : short}`;
  git(root, ["branch", "--end-of-options", branch, base]);
  const wt = mkdtempSync(join(tmpdir(), "public-sync-"));
  let ok = false;
  try {
    git(root, ["worktree", "add", "-q", wt, branch]);
    try {
      git(wt, ["apply", "--3way", "--index", "--whitespace=nowarn", "-"], { input: diff, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      throw new Error(`apply failed on ${branch} (branch removed): ${String(e.stderr || e.message).split("\n")[0]}`);
    }
    const extra = authors.slice(1).map((a) => `Co-authored-by: ${a}`);
    const msg = [subject, "", `Public-PR: ${label}`, ...extra].join("\n") + "\n";
    git(wt, ["commit", "-q", "--no-verify", "--no-gpg-sign", "--author", authors[0], "-F", "-"], { input: msg });
    ok = true;
  } finally {
    try {
      git(root, ["worktree", "remove", "--force", wt]);
    } catch {
      rmSync(wt, { recursive: true, force: true });
    }
    if (!ok) {
      try {
        git(root, ["worktree", "prune"]);
        git(root, ["branch", "-D", branch]);
      } catch {}
    }
  }
  return { branch, label, base };
}

// Same binary rule as check-private-terms.mjs: a NUL byte in the first 8000 bytes means skip.
function readBlobs(root, shas) {
  const out = execFileSync("git", ["cat-file", "--batch"], { cwd: root, input: shas.join("\n") + "\n", maxBuffer: 1024 * 1024 * 1024 });
  const res = [];
  let pos = 0;
  for (const sha of shas) {
    const nl = out.indexOf(10, pos);
    const [, type, size] = out.subarray(pos, nl).toString().split(" ");
    if (type !== "blob") throw new Error(`unexpected object for ${sha}: ${out.subarray(pos, nl).toString()}`);
    res.push(out.subarray(nl + 1, nl + 1 + Number(size)));
    pos = nl + 1 + Number(size) + 1;
  }
  return res;
}

function stripAiLines(message) {
  return message
    .split("\n")
    .filter((l) => {
      const t = /^(co-authored-by|signed-off-by|generated-by):(.*)$/i.exec(l);
      const drop = t ? AI.test(t[2]) : /generated with/i.test(l) && AI.test(l);
      if (drop) console.error(`public-sync: stripped from message: ${l}`);
      return !drop;
    })
    .join("\n")
    .trim();
}

export function exportPublic(root, ref, o = {}) {
  if (!o.message) throw new Error("--message is required");
  if (!o["public-branch"] && !o.initial) throw new Error("pass --public-branch <branch> or --initial");
  if (!(o["author-name"] && o["author-email"]) && !o["use-git-identity"])
    throw new Error("pass --author-name and --author-email (used for author and committer), or --use-git-identity");
  const commitSha = resolveCommit(root, ref);
  const treeSha = git(root, ["rev-parse", `${commitSha}^{tree}`]).trim();
  const entries = git(root, ["ls-tree", "-r", "-z", treeSha])
    .split("\0")
    .filter(Boolean)
    .map((e) => {
      const tab = e.indexOf("\t");
      const [mode, , sha] = e.slice(0, tab).split(" ");
      return { mode, sha, path: e.slice(tab + 1) };
    });
  const exclude = parseExcludeList(git(root, ["show", `${treeSha}:public-export.exclude`]));
  const dropped = entries.filter((e) => isExcluded(e.path, exclude)).map((e) => e.path);
  const kept = entries.filter((e) => !isExcluded(e.path, exclude));
  const sub = kept.find((e) => e.mode === "160000");
  if (sub) throw new Error(`submodule entry in the public tree: ${sub.path}; refusing`);
  const denyPath = resolve(root, o.denylist || process.env.WOLFPACK_PRIVATE_TERMS || ".github/privacy-denylist.txt");
  if (!existsSync(denyPath)) throw new Error(`no denylist at ${denyPath}; refusing to export without the privacy check`);
  const rules = parseDenylist(readFileSync(denyPath, "utf8"));
  const hits = [];
  const scan = (name, text) => {
    const active = rules.filter((r) => !(r.allow.length && isExcluded(name, r.allow)));
    for (const [n, line] of text.split("\n").entries())
      for (const r of active) {
        const m = r.re.exec(line);
        if (m) hits.push(`${name}:${n + 1}: ${m[0]} (${r.label})`);
      }
  };
  const bufs = kept.length
    ? readBlobs(
        root,
        kept.map((e) => e.sha),
      )
    : [];
  kept.forEach((e, i) => {
    if (bufs[i].subarray(0, 8000).includes(0)) return;
    scan(e.path, bufs[i].toString("utf8"));
  });
  if (o["use-git-identity"]) {
    try {
      scan("<git identity>", git(root, ["var", "GIT_COMMITTER_IDENT"]));
    } catch {}
  } else scan("<author>", `${o["author-name"]} <${o["author-email"]}>`);
  const message = stripAiLines(o.message);
  scan("<commit message>", message);
  if (hits.length) throw new Error(`private terms in the public export:\n${hits.join("\n")}`);

  const branch = o["public-branch"] || "public-initial";
  const refName = `refs/heads/${branch}`;
  let parent = null;
  if (o["public-branch"]) {
    try {
      parent = git(root, ["rev-parse", "--verify", "--end-of-options", refName], { stdio: ["ignore", "pipe", "pipe"] }).trim();
    } catch {
      throw new Error(`${refName} does not exist`);
    }
    const wts = git(root, ["worktree", "list", "--porcelain"]).split("\n");
    if (wts.includes(`branch ${refName}`)) throw new Error(`${branch} is checked out in a worktree; refusing`);
  } else if (git(root, ["for-each-ref", refName]).trim()) {
    throw new Error(`${refName} already exists; refusing --initial`);
  }

  const tmp = mkdtempSync(join(tmpdir(), "public-sync-idx-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(tmp, "index") };
    const run = (args, input) => execFileSync("git", args, { cwd: root, env, encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024 });
    run(["read-tree", treeSha]);
    if (dropped.length) run(["update-index", "--force-remove", "-z", "--stdin"], dropped.join("\0") + "\0");
    const tree = run(["write-tree"]).trim();
    const changes = (parent ? git(root, ["diff-tree", "-r", "--name-status", "--no-renames", parent, tree]).trim() : kept.map((e) => `A\t${e.path}`).join("\n"))
      .split("\n")
      .filter(Boolean);
    if (parent && !changes.length) return { unchanged: true, changes };
    if (o["dry-run"]) return { dryRun: true, changes };
    const cenv = { ...process.env };
    if (!o["use-git-identity"]) {
      cenv.GIT_AUTHOR_NAME = cenv.GIT_COMMITTER_NAME = o["author-name"];
      cenv.GIT_AUTHOR_EMAIL = cenv.GIT_COMMITTER_EMAIL = o["author-email"];
    }
    const commit = git(root, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", message], { env: cenv }).trim();
    git(root, ["update-ref", refName, commit, parent || ZERO]);
    return { commit, branch, changes };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function main(argv) {
  const { pos, o } = parseArgs(argv);
  const [cmd, ref] = pos;
  if (!cmd || !ref || o.help) {
    console.log(HELP);
    return o.help ? 0 : 1;
  }
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
  const remote = process.env.WOLFPACK_PUBLIC_REMOTE || "<public-remote>";
  if (cmd === "import") {
    const r = importPublic(root, ref, o);
    console.log(`Created ${r.branch}. Next:\n  push it to the private remote, then\n  gh pr create --base ${r.base} --head ${r.branch}`);
  } else if (cmd === "export") {
    const r = exportPublic(root, ref, o);
    if (r.unchanged) {
      console.log("public tree unchanged: nothing to export");
      return 0;
    }
    console.log(r.changes.join("\n"));
    if (r.dryRun) console.log(`(dry run: ${r.changes.length} change(s), nothing committed)`);
    else console.log(`Committed ${r.commit.slice(0, 10)} on ${r.branch}. Review it, then run yourself:\n  git push ${remote} ${r.branch}:main`);
  } else throw new Error(`unknown subcommand: ${cmd}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`public-sync: ${e.message}`);
    process.exitCode = 1;
  }
}
