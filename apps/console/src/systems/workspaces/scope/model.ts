// Typed adapter between the /workspace/tree payload (BranchNode) and what the scope views draw.
// If the API shape changes, change it here only.
export interface DirStat {
  /** Path relative to the worktree root, "/"-separated, no leading slash (e.g. "src/pack"). Totals include everything below. */
  path: string;
  files: number;
  lines: number;
  testLines: number;
  /** ms epoch. */
  lastChange?: number;
}
export interface BranchNode {
  kind?: string;
  branch?: string;
  path: string;
  stats?: { files: number; lines: number; testLines: number; lastChange?: number };
  health?: { stale?: boolean; unmerged?: boolean; dirty?: boolean; orphan?: boolean; unknown?: boolean; live?: boolean };
  children?: BranchNode[];
  /** EXTRA API FIELD (not yet served): per-directory totals of this worktree, flat, one entry per directory. */
  dirs?: DirStat[];
}
const num = (v: unknown): number => (typeof v === "number" ? v : 0);
/** The one adapter from the loose `/workspace/tree` payload (WorkspaceTreeResponse) to BranchNode. `root` is the path of the top worktree. */
export function toBranchNode(raw: Record<string, unknown>, root: string, workspaceName?: string): BranchNode {
  const st = (raw.stats ?? {}) as Record<string, unknown>;
  const h = (raw.health ?? {}) as Record<string, unknown>;
  const health: NonNullable<BranchNode["health"]> = {};
  for (const f of FLAGS) if (h[f] === true) health[f] = true;
  const kids = Array.isArray(raw.children) ? raw.children.map((c, i) => toBranchNode(c as Record<string, unknown>, `${root}#${i}`)) : [];
  let files = num(st.files),
    lines = num(st.lines),
    testLines = num(st.testLines);
  // The workspace node (repo root) is the sum of its worktrees. If the server ever sends real root counts, the larger of the two wins per field.
  if (raw.kind === "workspace") {
    let f = 0,
      l = 0,
      tl = 0;
    for (const k of kids) {
      f += k.stats?.files ?? 0;
      l += k.stats?.lines ?? 0;
      tl += k.stats?.testLines ?? 0;
    }
    files = Math.max(files, f);
    lines = Math.max(lines, l);
    testLines = Math.max(testLines, tl);
  }
  return {
    ...(typeof raw.kind === "string" ? { kind: raw.kind } : {}),
    ...(raw.kind === "workspace" && workspaceName ? { branch: workspaceName } : typeof raw.branch === "string" ? { branch: raw.branch } : {}),
    path: typeof raw.path === "string" ? raw.path : root,
    stats: { files, lines, testLines, ...(typeof st.lastChange === "number" ? { lastChange: st.lastChange } : {}) },
    health,
    children: kids,
    ...(Array.isArray(raw.dirs) ? { dirs: raw.dirs as DirStat[] } : {}),
  };
}
export interface BaseRepo {
  rel: string;
  name: string;
  path: string;
  kind: "git" | "folder";
  stats?: BranchNode["stats"];
}
function flat(n: Record<string, unknown>, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  out.push(n);
  if (Array.isArray(n.children)) for (const c of n.children) flat(c as Record<string, unknown>, out);
  return out;
}
/**
 * The repos the base scope can show: real checkouts only, never linked worktrees.
 * An old backend lists linked worktrees as repos of the workspace and returns the branch tree in `tree`, so the
 * tree decides: nodes of kind "base" are the real checkouts, nodes of kind "worktree"/"branch" are linked worktrees.
 * A git repo is kept only if the tree marks it "base" (when the tree has any base node); a folder repo is kept only
 * when the workspace holds no git checkout at all (a folder inside a git workspace is indistinguishable from a
 * linked worktree directory on an old backend). Without a tree the registry list is used as is.
 */
export function baseRepos(
  raw: Record<string, unknown> | undefined,
  inst: { path: string; workspace: string; repos?: { name: string; rel: string; kind: "git" | "folder" }[] | undefined },
): BaseRepo[] {
  const nodes = raw ? flat(raw) : [];
  const bases = new Map(nodes.filter((n) => n.kind === "base" && typeof n.path === "string").map((n) => [n.path as string, n]));
  const wts = new Set(nodes.filter((n) => (n.kind === "worktree" || n.kind === "branch") && typeof n.path === "string").map((n) => n.path as string));
  const abs = (rel: string) => (rel === "." || rel === "" ? inst.path : `${inst.path.replace(/\/$/, "")}/${rel}`);
  const listed = inst.repos?.length ? (inst.repos.some((r) => r.kind === "git") ? inst.repos.filter((r) => r.kind === "git") : inst.repos) : undefined;
  const cands: { name: string; rel: string; kind: "git" | "folder" }[] = listed
    ? listed
    : bases.size
      ? [...bases.keys()].map((p) => ({
          name: p.split("/").pop() ?? p,
          rel: p.startsWith(`${inst.path}/`) ? p.slice(inst.path.length + 1) : ".",
          kind: "git" as const,
        }))
      : [{ name: inst.workspace, rel: ".", kind: "git" }];
  const out: BaseRepo[] = [];
  for (const c of cands) {
    const path = abs(c.rel);
    if (wts.has(path)) continue;
    if (bases.size && (c.kind === "folder" || !bases.has(path))) continue;
    const st = bases.get(path)?.stats as Record<string, unknown> | undefined;
    out.push({ ...c, path, ...(st ? { stats: { files: num(st.files), lines: num(st.lines), testLines: num(st.testLines) } } : {}) });
  }
  return out;
}

export interface ScopeNode {
  name: string;
  /** Directory path relative to the root (worktree nodes: their absolute path). */
  path: string;
  files: number;
  lines: number;
  testLines: number;
  lastChange?: number;
  /** Health flags that are set (worktree nodes only). */
  flags: string[];
  children: ScopeNode[];
  /** false for a file leaf (listDir mode); otherwise a directory or worktree. */
  isDir?: boolean;
}

const FLAGS = ["dirty", "unmerged", "stale", "orphan", "live", "unknown"] as const;

/** Directories first, then by line count (largest first), then by name (owner rule). */
function sortNodes(nodes: ScopeNode[]): ScopeNode[] {
  const file = (n: ScopeNode) => (n.isDir === false ? 1 : 0);
  return nodes.sort((a, b) => file(a) - file(b) || b.lines - a.lines || a.name.localeCompare(b.name));
}

function fromDirs(dirs: DirStat[]): ScopeNode[] {
  const byPath = new Map<string, ScopeNode>();
  const tops: ScopeNode[] = [];
  for (const d of [...dirs].sort((a, b) => a.path.length - b.path.length)) {
    const segs = d.path.split("/");
    const node: ScopeNode = {
      name: segs[segs.length - 1] ?? d.path,
      path: d.path,
      files: d.files,
      lines: d.lines,
      testLines: d.testLines,
      lastChange: d.lastChange,
      flags: [],
      children: [],
    };
    byPath.set(d.path, node);
    const parent = segs.length > 1 ? byPath.get(segs.slice(0, -1).join("/")) : undefined;
    (parent ? parent.children : tops).push(node);
  }
  const sortDeep = (ns: ScopeNode[]) => sortNodes(ns).forEach((n) => sortDeep(n.children));
  sortDeep(tops);
  return tops;
}

/** Worktree BranchNode -> ScopeNode. Directory children come from `dirs` when the API serves it; otherwise child worktrees are shown. */
export function buildScope(node: BranchNode): ScopeNode {
  const s = node.stats ?? { files: 0, lines: 0, testLines: 0 };
  const own = node.path.split("/").filter(Boolean).pop() ?? node.path;
  // A plain folder is named by its own folder; a checkout by its branch (the path stays on `path`, shown on hover).
  const name = node.kind === "folder" ? own : (node.branch ?? own);
  const children = node.dirs ? fromDirs(node.dirs) : sortNodes((node.children ?? []).map(buildScope));
  return {
    name,
    path: node.path,
    files: s.files,
    lines: s.lines,
    testLines: s.testLines,
    lastChange: s.lastChange,
    flags: FLAGS.filter((f) => node.health?.[f]),
    children,
  };
}

export function findNode(root: ScopeNode, path: string): ScopeNode | undefined {
  if (root.path === path) return root;
  for (const c of root.children) {
    const hit = findNode(c, path);
    if (hit) return hit;
  }
  return undefined;
}

export function testRatio(n: { lines: number; testLines: number }): number | null {
  return n.lines > 0 ? Math.min(1, n.testLines / n.lines) : null;
}

export interface DirEntry {
  path: string;
  files: number;
  lines: number;
  testLines: number;
  lastChange?: number;
}
export interface FileEntry {
  path: string;
  lines: number;
  testLines: number;
  lastChange?: number;
  binary?: boolean;
}
/** Lazy per-directory listing (one level). `dir` is relative to the worktree root, "" for the root. */
export type ListDir = (dir: string) => Promise<{ dirs: DirEntry[]; files: FileEntry[] }>;

export function entriesToNodes(r: { dirs: DirEntry[]; files: FileEntry[] }): ScopeNode[] {
  const nm = (p: string) => p.split("/").pop() ?? p;
  const d = r.dirs.map((x): ScopeNode => ({
    name: nm(x.path),
    path: x.path,
    files: x.files,
    lines: x.lines,
    testLines: x.testLines,
    lastChange: x.lastChange,
    flags: [],
    children: [],
    isDir: true,
  }));
  const f = r.files.map((x): ScopeNode => ({
    name: nm(x.path),
    path: x.path,
    files: 1,
    lines: x.lines,
    testLines: x.testLines,
    lastChange: x.lastChange,
    flags: x.binary ? ["binary"] : [],
    children: [],
    isDir: false,
  }));
  return sortNodes([...d, ...f]);
}
