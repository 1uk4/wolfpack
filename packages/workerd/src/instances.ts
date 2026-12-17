import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { ReportedInstanceSchema, type ReportedInstance } from "@wolfpack/protocol";

const run = promisify(execFile);
const MANIFEST = ".wolfpack/workspace.yaml";
const SHA = /^[0-9a-f]{7,40}$/;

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

/** The commit HEAD points at, read from `.git/HEAD` and the ref file (or packed-refs); undefined when that is not a plain `.git` directory (a worktree's `.git` file, a ref git packed some other way). */
function headShaFromFiles(root: string): { sha?: string; key: string } {
  const gitDir = join(root, ".git");
  const headFile = join(gitDir, "HEAD");
  const head = read(headFile)?.trim();
  if (head === undefined) return { key: "none" };
  const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
  const refFile = ref ? join(gitDir, ref) : undefined;
  // The key is the mtime of HEAD and of the ref it names: a commit moves the ref file, a checkout moves HEAD.
  const key = `${mtime(headFile)}:${refFile ? mtime(refFile) : 0}`;
  if (!ref) return { ...(SHA.test(head) ? { sha: head } : {}), key };
  const loose = read(refFile!)?.trim();
  if (loose && SHA.test(loose)) return { sha: loose, key };
  for (const line of (read(join(gitDir, "packed-refs")) ?? "").split("\n")) {
    const m = /^([0-9a-f]{40}) (\S+)$/.exec(line);
    if (m && m[2] === ref) return { sha: m[1]!, key };
  }
  return { key };
}

const refCache = new Map<string, { key: string; ref: string | undefined }>();

/** `<.wolfpack/workspace.yaml>@<HEAD sha>` when the root has a manifest; undefined when it has none or the sha cannot be found (never throws). Cached per root on the HEAD/ref mtimes; git is spawned only when the files cannot answer. */
export async function manifestRefOf(root: string): Promise<string | undefined> {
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

/**
 * The workspace checkouts this machine reports: one row per wolf, at the checkout the wolf works in (`capability.workspace`, the
 * root wolfd registers for /workspace/tree). `workspace` is that checkout's name; `domain` is set when the wolf has a KB domain of the same name.
 * A row the hub would refuse (a name it cannot hold) is dropped here, so one odd folder never costs the whole report.
 */
export async function instancesOf(wolves: { identity: { name: string; domains: string[] }; capability: { workspace: string } }[]): Promise<ReportedInstance[]> {
  const out: ReportedInstance[] = [];
  const refs = new Map<string, Promise<string | undefined>>(); // one lookup per root, however many wolves share it
  const seen = new Set<string>();
  for (const w of wolves) {
    const root = w.capability.workspace;
    if (!refs.has(root)) refs.set(root, manifestRefOf(root));
    const manifestRef = await refs.get(root);
    const workspace = workspaceNameOf(root);
    const row = ReportedInstanceSchema.safeParse({ workspace, wolf: w.identity.name, path: root, ...(manifestRef ? { manifestRef } : {}), ...(w.identity.domains.includes(workspace) ? { domain: workspace } : {}) });
    const key = `${w.identity.name}:${workspace}`;
    if (!row.success || seen.has(key)) continue;
    seen.add(key);
    out.push(row.data);
  }
  return out;
}
