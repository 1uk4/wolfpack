/** Git reads of the sub-agent manager: the main checkout's state, and what a child's branch still holds. */
import { createHash } from "node:crypto";
import type { ChildRecord } from "../store/subagent-store.js";
import { workspace } from "../../adapters/workspace.js";
const { gitOk, gitRaw } = workspace();

/** How long the main checkout may take to answer git before the check is skipped. */
const MAIN_STATE_MS = 5000;

export interface MainState {
  path: string;
  head: string;
  count: number;
  hash: string;
}

/** The main checkout's HEAD, and how many uncommitted files it has with a hash of them (undefined when git cannot say in time). */
export async function mainState(dir: string): Promise<MainState | undefined> {
  const read = async (): Promise<MainState | undefined> => {
    try {
      const head = await gitOk(dir, ["rev-parse", "HEAD"]);
      // A watcher must not write into the main checkout's .git: no optional index lock (status would refresh and rewrite the
      // index, racing whoever removes or edits that repo), and a read the race below gave up on is killed, not left running.
      const r = await gitRaw(dir, ["status", "--porcelain", "--untracked-files=all"], { noOptionalLocks: true, timeoutMs: MAIN_STATE_MS });
      if (r.code !== 0) throw new Error(`git status failed in ${dir}`);
      const lines = r.stdout
        .toString("utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .sort();
      return { path: dir, head, count: lines.length, hash: createHash("sha1").update(lines.join("\n")).digest("hex") };
    } catch {
      return undefined;
    }
  };
  return Promise.race([read(), new Promise<undefined>((r) => setTimeout(() => r(undefined), MAIN_STATE_MS).unref())]);
}

/** Commits on the child's branch that are in no other branch yet: against `featureBranch`, or for a home child the commit it was cut from. undefined when it cannot be counted. */
export async function unmergedCount(rec: ChildRecord, featureBranch: string | undefined): Promise<number | undefined> {
  const ws = rec.workspace;
  if (!ws) return undefined;
  const base = featureBranch ?? rec.base;
  if (!base) return undefined;
  try {
    const n = Number(await gitOk(ws.repo.mainDir, ["rev-list", "--count", `${base}..${ws.branch}`]));
    return Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
}

/** Files with uncommitted changes in the child's worktree (staged, unstaged and untracked); undefined when it cannot be read. */
export async function dirtyCount(rec: ChildRecord): Promise<number | undefined> {
  if (!rec.workspace) return undefined;
  try {
    return (await gitOk(rec.workspace.path, ["status", "--porcelain", "--untracked-files=all"])).split("\n").filter(Boolean).length;
  } catch {
    return undefined;
  }
}
