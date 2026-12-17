import { execFile, type ChildProcess } from "node:child_process";

export interface Run { code: number; stdout: Buffer; stderr: string }
/** Runs git with argv in cwd; `input` goes to stdin. Inject a counting wrapper in tests. */
export type Exec = (cwd: string, args: string[], input?: string) => Promise<Run>;

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0" };

export const GIT_TIMEOUT_MS = 15_000;

/** A git runner that kills a command after `timeoutMs` (code 124) and can kill whatever is still running (`kill`). */
export function createExec(timeoutMs = GIT_TIMEOUT_MS): { exec: Exec; kill: () => void } {
  const running = new Set<ChildProcess>();
  const exec: Exec = (cwd, args, input) => new Promise((resolve) => {
    const child = execFile("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "buffer", maxBuffer: 64 * 1024 * 1024, env: ENV, timeout: timeoutMs, killSignal: "SIGKILL" }, (err, stdout, stderr) => {
      running.delete(child);
      const e = err as { code?: unknown; killed?: boolean } | null;
      const code = !e ? 0 : e.killed ? 124 : typeof e.code === "number" ? e.code : 1;
      resolve({ code, stdout: stdout ?? Buffer.alloc(0), stderr: stderr ? stderr.toString("utf8") : "" });
    });
    running.add(child);
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
  return { exec, kill: () => { for (const c of running) c.kill("SIGKILL"); } };
}

export const defaultExec: Exec = createExec().exec;

async function ok(exec: Exec, cwd: string, args: string[]): Promise<Buffer> {
  const r = await exec(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim().slice(0, 200)}`);
  return r.stdout;
}

export interface Worktree { path: string; head: string; branch?: string; detached: boolean; bare: boolean }

export async function listWorktrees(exec: Exec, cwd: string): Promise<Worktree[]> {
  const out = (await ok(exec, cwd, ["worktree", "list", "--porcelain", "-z"])).toString("utf8");
  const list: Worktree[] = [];
  let cur: Worktree | undefined;
  for (const f of out.split("\0")) {
    if (f.startsWith("worktree ")) { cur = { path: f.slice(9), head: "", detached: false, bare: false }; list.push(cur); }
    else if (!cur) continue;
    else if (f.startsWith("HEAD ")) cur.head = f.slice(5);
    else if (f.startsWith("branch ")) cur.branch = f.slice(7).replace(/^refs\/heads\//, "");
    else if (f === "detached") cur.detached = true;
    else if (f === "bare") cur.bare = true;
  }
  return list.filter((w) => !w.bare);
}

export interface IndexEntry { path: string; sha: string }
export async function lsFilesWithShas(exec: Exec, cwd: string): Promise<IndexEntry[]> {
  const out = (await ok(exec, cwd, ["ls-files", "-z", "-s"])).toString("utf8");
  const seen = new Map<string, IndexEntry>();
  for (const e of out.split("\0")) {
    const m = /^(\d+) ([0-9a-f]+) \d\t([\s\S]+)$/.exec(e);
    if (m && m[1] !== "160000") seen.set(m[3], { path: m[3], sha: m[2] });
  }
  return [...seen.values()];
}

export interface StatusEntry { path: string; untracked: boolean; deleted: boolean }
export async function status(exec: Exec, cwd: string): Promise<StatusEntry[]> {
  const toks = (await ok(exec, cwd, ["status", "--porcelain=v2", "-z", "--untracked-files=all"])).toString("utf8").split("\0");
  const res: StatusEntry[] = [];
  const nth = (s: string, n: number) => { let i = 0; for (let k = 0; k < n; k++) i = s.indexOf(" ", i) + 1; return s.slice(i); };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.startsWith("1 ")) res.push({ path: nth(t, 8), untracked: false, deleted: t[3] === "D" || t[2] === "D" });
    else if (t.startsWith("2 ")) { res.push({ path: nth(t, 9), untracked: false, deleted: t[3] === "D" }); i++; }
    else if (t.startsWith("u ")) res.push({ path: nth(t, 10), untracked: false, deleted: t[3] === "D" });
    else if (t.startsWith("? ")) res.push({ path: t.slice(2), untracked: true, deleted: false });
  }
  return res;
}

/** Line counts of blobs, one `cat-file --batch-check` and chunked `--batch` streams for blobs up to maxBytes. */
export async function blobLines(exec: Exec, cwd: string, shas: string[], maxBytes: number, onChunk?: () => Promise<void>): Promise<Map<string, { lines: number; binary: boolean }>> {
  const res = new Map<string, { lines: number; binary: boolean }>();
  if (!shas.length) return res;
  const check = (await ok2(exec, cwd, ["cat-file", "--batch-check"], shas.join("\n") + "\n")).toString("utf8").split("\n");
  const small: string[] = [];
  const sizes = new Map<string, number>();
  check.forEach((l, i) => {
    const m = /^[0-9a-f]+ blob (\d+)$/.exec(l);
    if (!m) return; // missing or unreadable: leave unset so it is never cached as binary
    if (Number(m[1]) > maxBytes) res.set(shas[i], { lines: 0, binary: true });
    else { small.push(shas[i]); sizes.set(shas[i], Number(m[1])); }
  });
  let chunk: string[] = [], bytes = 0;
  const flush = async () => {
    if (!chunk.length) return;
    const buf = await ok2(exec, cwd, ["cat-file", "--batch"], chunk.join("\n") + "\n");
    let pos = 0;
    for (const sha of chunk) {
      const nl = buf.indexOf(10, pos);
      const size = Number(buf.subarray(pos, nl).toString("utf8").split(" ")[2]);
      const body = buf.subarray(nl + 1, nl + 1 + size);
      res.set(sha, countText(body));
      pos = nl + 1 + size + 1;
    }
    chunk = []; bytes = 0;
    if (onChunk) await onChunk();
  };
  for (const s of small) {
    chunk.push(s); bytes += sizes.get(s)!;
    if (bytes > 8 * 1024 * 1024) await flush();
  }
  await flush();
  return res;
}
const ok2 = async (exec: Exec, cwd: string, args: string[], input: string) => {
  const r = await exec(cwd, args, input);
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim().slice(0, 200)}`);
  return r.stdout;
};

export function countText(buf: Buffer): { lines: number; binary: boolean } {
  if (buf.subarray(0, 8000).includes(0)) return { lines: 0, binary: true };
  let n = 0;
  for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) n++;
  if (buf.length && buf[buf.length - 1] !== 10) n++;
  return { lines: n, binary: false };
}

export async function numstatAgainst(exec: Exec, cwd: string, base: string, head: string): Promise<{ files: number; added: number; removed: number }> {
  const out = (await ok(exec, cwd, ["diff", "--numstat", "--no-renames", "-z", `${base}...${head}`])).toString("utf8");
  let files = 0, added = 0, removed = 0;
  for (const e of out.split("\0")) {
    const m = /^(\d+|-)\t(\d+|-)\t/.exec(e);
    if (!m) continue;
    files++;
    if (m[1] !== "-") { added += Number(m[1]); removed += Number(m[2]); }
  }
  return { files, added, removed };
}

export async function commitTime(exec: Exec, cwd: string): Promise<number | undefined> {
  const r = await exec(cwd, ["log", "-1", "--format=%ct", "HEAD"]);
  const n = Number(r.stdout.toString("utf8").trim());
  return r.code === 0 && n > 0 ? n * 1000 : undefined;
}

/**
 * True only when proven: the tip is an ancestor of base (ahead == 0), or merging it into base leaves base's tree unchanged.
 * `git cherry` is deliberately not used: it skips merge commits and cannot see a later revert, so it gave false "merged".
 * `merge-tree --write-tree` needs git >= 2.38; on older git it fails and the branch is reported unmerged (the safe side).
 */
export async function isMerged(exec: Exec, cwd: string, base: string, head: string, baseTree?: string): Promise<boolean> {
  const ahead = Number((await ok(exec, cwd, ["rev-list", "--count", `${base}..${head}`])).toString("utf8").trim());
  if (ahead === 0) return true;
  const mt = await exec(cwd, ["merge-tree", "--write-tree", base, head]);
  if (mt.code !== 0) return false;
  const tree = mt.stdout.toString("utf8").split("\n")[0].trim();
  const bt = baseTree ?? (await ok(exec, cwd, ["rev-parse", `${base}^{tree}`])).toString("utf8").trim();
  return tree.length > 0 && tree === bt;
}

export async function treeOf(exec: Exec, cwd: string, sha: string): Promise<string> {
  return (await ok(exec, cwd, ["rev-parse", `${sha}^{tree}`])).toString("utf8").trim();
}

const DEFAULT_IGNORED = new Set(["node_modules", "dist", "build", ".turbo", "coverage", ".next", ".pnpm-store"]);
/** True when git-ignored files exist outside the default build/cache list. --directory keeps the listing to one entry per ignored directory. */
export async function hasExtraIgnored(exec: Exec, cwd: string): Promise<boolean> {
  const out = (await ok(exec, cwd, ["ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z"])).toString("utf8");
  return out.split("\0").some((p) => p && !DEFAULT_IGNORED.has(p.split("/")[0]));
}
