import { existsSync, lstatSync, realpathSync } from "node:fs";
import { copyFile, readdir, rm, stat, utimes } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { git, shellQuote } from "./git.js";
import type { Workspace } from "./workspaces.js";

const PREFIX = "refs/wolfpack/abandoned";
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const IDENTITY = {
  GIT_AUTHOR_NAME: "wolfpack",
  GIT_AUTHOR_EMAIL: "wolfpack@localhost",
  GIT_COMMITTER_NAME: "wolfpack",
  GIT_COMMITTER_EMAIL: "wolfpack@localhost",
};
const UNFINISHED = [
  ["rebase-merge", "rebase --abort"],
  ["rebase-apply/applying", "am --abort"],
  ["rebase-apply", "rebase --abort"],
  ["MERGE_HEAD", "merge --abort"],
  ["CHERRY_PICK_HEAD", "cherry-pick --abort"],
  ["REVERT_HEAD", "revert --abort"],
] as const;

export interface AbandonedCopy {
  ref: string;
  unsaved: boolean;
  otherTip: boolean;
  staged: boolean;
}

const refuse = (why: string): never => {
  throw new Error(`nothing was deleted: ${why}`);
};

async function run(cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
  const r = await git(cwd, args, env);
  if (r.code !== 0) refuse(`\`git ${args.join(" ")}\` failed in ${cwd} (${r.stderr.trim()}); fix what git reports there, then abandon again.`);
  return r.stdout.replace(/\n$/, "");
}

async function find(cwd: string, args: string[]): Promise<string | undefined> {
  const r = await git(cwd, args);
  return r.code === 1 ? undefined : run(cwd, args);
}

const commitOf = (cwd: string, rev: string) => find(cwd, ["rev-parse", "-q", "--verify", `${rev}^{commit}`]);

const realParent = (path: string): string => {
  try {
    return join(realpathSync.native(dirname(path)), basename(path));
  } catch {
    return resolve(path);
  }
};

export async function isListed(child: Workspace): Promise<boolean> {
  const list = await run(child.repo.mainDir, ["worktree", "list", "--porcelain", "-z"]);
  return list.split("\0").some((line) => line.startsWith("worktree ") && realParent(line.slice("worktree ".length)) === realParent(child.path));
}

async function assertWorktree(path: string): Promise<void> {
  const top = await git(path, ["rev-parse", "--show-toplevel"]);
  if (top.code === 0 && realParent(top.stdout.trim()) === realParent(path)) return;
  refuse(`${path} is no longer a git worktree; move it aside with \`mv ${shellQuote(path)} ${shellQuote(`${path}.leftover`)}\`, then abandon again.`);
}

async function assertSettled(path: string): Promise<void> {
  for (const [file, command] of UNFINISHED) {
    if (!existsSync(resolve(path, await run(path, ["rev-parse", "--git-path", file])))) continue;
    refuse(`an operation is unfinished in the worktree; end it with \`git -C ${shellQuote(path)} ${command}\`, then abandon again.`);
  }
}

async function assertNoHidden(path: string): Promise<void> {
  const entries = (await run(path, ["ls-files", "-v", "-z"])).split("\0").filter(Boolean);
  const assumed = entries.filter((e) => e[0] !== e[0]!.toUpperCase()).map((e) => e.slice(2));
  const skipped = entries.filter((e) => e[0]!.toUpperCase() === "S" && lstatSync(join(path, e.slice(2)), { throwIfNoEntry: false })).map((e) => e.slice(2));
  for (const [flag, files] of [
    ["--no-assume-unchanged", assumed],
    ["--no-skip-worktree", skipped],
  ] as const) {
    if (files.length === 0) continue;
    const command = `git -C ${shellQuote(path)} update-index ${flag} -- ${files.map(shellQuote).join(" ")}`;
    refuse(`git is told to ignore changes to some files; run \`${command}\`, then abandon again.`);
  }
}

async function onIndexCopy(path: string, fn: (env: Record<string, string>) => Promise<string>): Promise<string> {
  const index = resolve(path, await run(path, ["rev-parse", "--git-path", "index"]));
  const copy = `${index}.wolfpack-${process.pid}-${Date.now()}`;
  try {
    const at = await stat(index).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? undefined : Promise.reject(e)));
    if (at) {
      await copyFile(index, copy);
      // A newer mtime than the original's would make git miss a same-size edit made in the same second.
      const mtime = Math.floor(at.mtimeMs / 1000);
      await utimes(copy, mtime, mtime);
    }
    return await fn({ GIT_INDEX_FILE: copy });
  } finally {
    await rm(copy, { force: true });
  }
}

async function assertNoNestedRepo(path: string, tree: string): Promise<void> {
  for (const entry of (await run(path, ["ls-tree", "-r", "-z", tree])).split("\0")) {
    if (!entry.startsWith("160000 ")) continue;
    const name = entry.slice(entry.indexOf("\t") + 1);
    const inside = await readdir(join(path, name)).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? [] : Promise.reject(e)));
    if (inside.length === 0) continue;
    const command = `mv ${shellQuote(join(path, name))} ${shellQuote(`${path}-${name.replaceAll("/", "-")}-saved`)}`;
    refuse(`${name} is a nested repository or filled submodule that a copy cannot hold; move it out with \`${command}\`, then abandon again.`);
  }
}

const commit = (cwd: string, tree: string, parents: string[], message: string) =>
  run(cwd, ["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", message], IDENTITY);

async function snapshot(child: Workspace, tip: string | undefined): Promise<Omit<AbandonedCopy, "ref"> & { sha: string }> {
  const { path, branch } = child;
  await assertWorktree(path);
  await assertSettled(path);
  await assertNoHidden(path);
  const head = await commitOf(path, "HEAD");
  const onBranch = (await find(path, ["symbolic-ref", "-q", "HEAD"])) === `refs/heads/${branch}`;
  const conflicted = (await run(path, ["ls-files", "-u"])) !== "";
  const index = conflicted ? undefined : await onIndexCopy(path, (env) => run(path, ["write-tree"], env));
  const files = await onIndexCopy(path, async (env) => {
    await run(path, ["add", "-A"], env);
    return run(path, ["write-tree"], env);
  });
  await assertNoNestedRepo(path, files);
  const headTree = head ? await run(path, ["rev-parse", `${head}^{tree}`]) : undefined;
  const holds = async (tree: string) => (headTree ? tree !== headTree : (await run(path, ["ls-tree", tree])) !== "");
  const unsaved = await holds(files);
  const staged = index !== undefined && index !== files && (await holds(index));
  const otherTip = head !== undefined && tip !== undefined && head !== tip;
  const parents = [...new Set([head, tip].filter((sha) => sha !== undefined))];
  const found = { unsaved, otherTip, staged };
  if (unsaved || staged) {
    if (staged) parents.push(await commit(path, index, head ? [head] : [], `abandoned ${branch}: staged`));
    return { ...found, sha: await commit(path, files, parents, `abandoned ${branch}: unsaved files`) };
  }
  if (otherTip && !onBranch) return { ...found, sha: await commit(path, headTree!, parents, `abandoned ${branch}: HEAD and branch`) };
  return { ...found, sha: head ?? tip ?? (await commit(path, files, [], `abandoned ${branch}`)) };
}

export async function saveCopy(child: Workspace): Promise<AbandonedCopy> {
  const main = child.repo.mainDir;
  const tip = await commitOf(main, `refs/heads/${child.branch}`);
  const { sha, ...found } = existsSync(child.path)
    ? await snapshot(child, tip)
    : { sha: tip ?? refuse(`neither ${child.path} nor ${child.branch} exists.`), unsaved: false, otherTip: false, staged: false };
  for (let ms = Date.now(); ; ms++) {
    const ref = `${PREFIX}/${child.branch}/${ms}`;
    const written = await git(main, ["update-ref", ref, sha, ""]);
    if (written.code === 0) return { ref, ...found };
    if (!(await commitOf(main, ref))) refuse(`the copy ${ref} could not be written (${written.stderr.trim()}); fix that, then abandon again.`);
  }
}

export async function pruneCopies(main: string): Promise<void> {
  for (const ref of (await run(main, ["for-each-ref", "--format=%(refname)", `${PREFIX}/`])).split("\n").filter(Boolean)) {
    const ms = Number(ref.slice(ref.lastIndexOf("/") + 1));
    if (ms && Date.now() - ms > KEEP_MS) await run(main, ["update-ref", "-d", ref]);
  }
}
