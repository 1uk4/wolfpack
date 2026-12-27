import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { discoverWorkspaces, listRepos } from "@wolfpack/workspaces";
import { ReportedInstanceSchema, type ReportedInstance } from "@wolfpack/protocol";

const run = promisify(execFile);
const MANIFEST = ".wolfpack/workspace.yaml";
const SHA = /^[0-9a-f]{7,64}$/;

const mtime = (f: string): number => {
  try {
    return statSync(f).mtimeMs;
  } catch {
    return -1;
  }
};
const read = (f: string): string | undefined => {
  try {
    return readFileSync(f, "utf8");
  } catch {
    return undefined;
  }
};

/** Where a checkout's HEAD lives: `.git` is a directory (HEAD and refs together) or, in a worktree, a file `gitdir: <path>` whose `commondir` holds the shared refs and packed-refs. */
function gitDirsOf(root: string): { headDir: string; commonDir: string } | undefined {
  const dot = join(root, ".git");
  let st;
  try {
    st = statSync(dot);
  } catch {
    return undefined;
  }
  if (st.isDirectory()) return { headDir: dot, commonDir: dot };
  const m = /^gitdir:\s*(.+)$/m.exec(read(dot) ?? "");
  if (!m) return undefined;
  const headDir = resolve(root, m[1]!.trim());
  const common = read(join(headDir, "commondir"))?.trim();
  return { headDir, commonDir: common ? resolve(headDir, common) : headDir };
}

/** The commit HEAD points at, read from HEAD and the ref file (or packed-refs) without spawning git; no sha when the files cannot say (git is then asked). */
function headShaFromFiles(root: string): { sha?: string; key: string } {
  const dirs = gitDirsOf(root);
  if (!dirs) return { key: "none" };
  const headFile = join(dirs.headDir, "HEAD");
  const head = read(headFile)?.trim();
  if (head === undefined) return { key: "none" };
  const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
  // A branch ref is loose in the common dir (a worktree's own HEAD is in its private dir), else in packed-refs.
  const refFile = ref ? join(dirs.commonDir, ref) : undefined;
  // The key is the mtime of HEAD and of the ref it names: a commit moves the ref file, a checkout moves HEAD.
  const key = `${mtime(headFile)}:${refFile ? mtime(refFile) : 0}:${mtime(join(dirs.commonDir, "packed-refs"))}`;
  if (!ref) return { ...(SHA.test(head) ? { sha: head } : {}), key };
  const loose = read(refFile!)?.trim();
  if (loose && SHA.test(loose)) return { sha: loose, key };
  for (const line of (read(join(dirs.commonDir, "packed-refs")) ?? "").split("\n")) {
    const m = /^([0-9a-f]{40,64}) (\S+)$/.exec(line);
    if (m && m[2] === ref) return { sha: m[1]!, key };
  }
  return { key };
}

const refCache = new Map<string, { key: string; ref: string | undefined }>();

/** `<.wolfpack/workspace.yaml>@<HEAD sha>` when the root has a manifest; undefined when it has none or the sha cannot be found (never throws). Cached per root on the HEAD/ref mtimes; git is spawned only when the files cannot answer. */
async function manifestRefOf(root: string): Promise<string | undefined> {
  if (!existsSync(join(root, MANIFEST))) return undefined;
  const { sha, key } = headShaFromFiles(root);
  const hit = refCache.get(root);
  if (hit && hit.key === key && key !== "none") return hit.ref;
  let found = sha;
  if (!found) {
    try {
      found = (await run("git", ["rev-parse", "HEAD"], { cwd: root, timeout: 5000 })).stdout.trim();
    } catch {
      found = undefined;
    }
  }
  const ref = found && SHA.test(found) ? `${MANIFEST}@${found}` : undefined;
  refCache.set(root, { key, ref });
  return ref;
}

/** The workspace name of a checkout: the manifest's `name`, else the folder name. */
function workspaceNameOf(root: string): string {
  const m = /^name:\s*["']?([^\s"'#]+)/m.exec(read(join(root, MANIFEST)) ?? "");
  return m?.[1] ?? basename(root);
}

const FRESH_MS = 30_000;
const discCache = new Map<string, { at: number; found: ReturnType<typeof discoverWorkspaces> }>();
const repoCache = new Map<string, { at: number; repos: ReturnType<typeof listRepos> }>();
const refMemo = new Map<string, { at: number; ref: string | undefined }>();
/** Discovery, repo listing and manifest refs are re-read at most every 30 s per wolf/dir: the report runs often. */
async function discovered(root: string, wolf: string) {
  const k = `${root}\0${wolf}`,
    hit = discCache.get(k);
  if (hit && Date.now() - hit.at < FRESH_MS && hit.found.every((d) => existsSync(d.dir))) return hit; // a removed folder drops on the next report
  const e = { at: Date.now(), found: discoverWorkspaces(root, wolf) };
  discCache.set(k, e);
  return e;
}
async function reposOf(dir: string, wolf?: string) {
  const hit = repoCache.get(dir);
  if (hit && Date.now() - hit.at < FRESH_MS && hit.repos.every((r) => existsSync(join(dir, r.rel)))) return hit.repos;
  const repos = listRepos(dir, wolf);
  repoCache.set(dir, { at: Date.now(), repos });
  return repos;
}
async function cachedRef(root: string) {
  const hit = refMemo.get(root);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.ref;
  const ref = await manifestRefOf(root);
  refMemo.set(root, { at: Date.now(), ref });
  return ref;
}

/**
 * The workspace checkouts this machine reports: one row per wolf, at the checkout the wolf works in (`capability.workspace`, the
 * root wolfd registers for /workspace/tree). `workspace` is that checkout's name; `domain` is set when the wolf has a KB domain of the same name.
 * A row the hub would refuse (a name it cannot hold) is dropped here, so one odd folder never costs the whole report.
 */
export async function instancesOf(
  wolves: {
    identity: { name: string; domains: string[] };
    capability: { workspace: string };
    /** The wolf's workspaces root: every workspace found under it is reported. */ workspacesRoot?: string;
  }[],
  log: (m: string) => void = () => {},
): Promise<ReportedInstance[]> {
  const out: ReportedInstance[] = [];
  const refs = new Map<string, Promise<string | undefined>>(); // one lookup per root, however many wolves share it
  const index = new Map<string, number>(); // (wolf, workspace) -> position in `out`: the last row wins, as at the hub
  const push = (key: string, r: ReportedInstance) => {
    const at = index.get(key);
    if (at === undefined) {
      index.set(key, out.length);
      out.push(r);
    } else out[at] = r;
  };
  for (const w of wolves) {
    const found = w.workspacesRoot ? (await discovered(w.workspacesRoot, w.identity.name)).found : [];
    if (found.length) {
      for (const d of found) {
        const key = `${w.identity.name}:${d.name}`;
        const ref = await cachedRef(d.homeCheckout ?? d.dir);
        const row = ReportedInstanceSchema.safeParse({
          workspace: d.name,
          wolf: w.identity.name,
          path: d.dir,
          domain: d.domain,
          repos: await reposOf(d.dir, w.identity.name),
          ...(ref ? { manifestRef: ref } : {}),
        });
        if (!row.success) {
          log(
            `[workerd] workspace ${JSON.stringify(d.name).slice(0, 80)} of wolf ${JSON.stringify(w.identity.name).slice(0, 80)} not reported: ${row.error.issues[0]?.message ?? "invalid"}`,
          );
          continue;
        }
        push(key, row.data);
      }
      continue;
    }
    const root = w.capability.workspace;
    if (!refs.has(root)) refs.set(root, manifestRefOf(root));
    const manifestRef = await refs.get(root);
    const workspace = workspaceNameOf(root);
    const row = ReportedInstanceSchema.safeParse({
      workspace,
      wolf: w.identity.name,
      path: root,
      ...(manifestRef ? { manifestRef } : {}),
      ...(w.identity.domains.includes(workspace) ? { domain: workspace } : {}),
    });
    const key = `${w.identity.name}:${workspace}`;
    if (!row.success) {
      log(
        `[workerd] workspace instance of wolf ${JSON.stringify(w.identity.name).slice(0, 80)} at ${JSON.stringify(root).slice(0, 200)} not reported: ${row.error.issues[0]?.path.join(".") ?? ""} ${row.error.issues[0]?.message ?? "invalid"}`,
      );
      continue;
    }
    push(key, row.data);
  }
  return out;
}
