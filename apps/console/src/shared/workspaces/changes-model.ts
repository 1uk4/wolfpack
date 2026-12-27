/** The changes of a set as the page shows them: totals, status counts, a folder tree and the chip/text filter. Pure. */
export type ChangeStatus = "A" | "M" | "D";
export interface FileChange {
  path: string;
  status: ChangeStatus;
  added: number;
  removed: number;
  binary: boolean;
  source: "journal" | "watcher" | "git";
}
export interface ChangeFilter {
  /** Empty: every status. */
  statuses: readonly ChangeStatus[];
  text: string;
}
export interface TreeNode {
  name: string;
  path: string;
  kind: "dir" | "file";
  added: number;
  removed: number;
  fileCount: number;
  children?: TreeNode[];
  file?: FileChange;
}

export function totals(files: readonly FileChange[]): { files: number; added: number; removed: number } {
  return { files: files.length, added: files.reduce((s, f) => s + f.added, 0), removed: files.reduce((s, f) => s + f.removed, 0) };
}

export function statusCounts(files: readonly FileChange[]): Record<ChangeStatus, number> {
  const c: Record<ChangeStatus, number> = { A: 0, M: 0, D: 0 };
  for (const f of files) c[f.status]++;
  return c;
}

export function filterFiles(files: readonly FileChange[], f: ChangeFilter): FileChange[] {
  const t = f.text.trim().toLowerCase();
  return files.filter((x) => (f.statuses.length === 0 || f.statuses.includes(x.status)) && (t === "" || x.path.toLowerCase().includes(t)));
}

/** Folders first (alphabetical), then files (alphabetical); every folder carries its rolled-up counts. */
export function changeTree(files: readonly FileChange[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", kind: "dir", added: 0, removed: 0, fileCount: 0, children: [] };
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    let at = root;
    at.added += file.added;
    at.removed += file.removed;
    at.fileCount++;
    parts.forEach((name, i) => {
      const last = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join("/");
      let next = at.children!.find((c) => c.name === name && c.kind === (last ? "file" : "dir"));
      if (!next) {
        next = last
          ? { name, path, kind: "file", added: 0, removed: 0, fileCount: 0, file }
          : { name, path, kind: "dir", added: 0, removed: 0, fileCount: 0, children: [] };
        at.children!.push(next);
      }
      if (!last) {
        next.added += file.added;
        next.removed += file.removed;
        next.fileCount++;
      } else {
        next.added = file.added;
        next.removed = file.removed;
        next.fileCount = 1;
      }
      at = next;
    });
  }
  const sort = (ns: TreeNode[]) => {
    ns.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
    for (const n of ns) if (n.children) sort(n.children);
  };
  sort(root.children!);
  return root.children!.map(compact);
}

/** A folder whose only child is a folder joins it into one row (`apps/console/src`), like VS Code's compact folders. */
function compact(n: TreeNode): TreeNode {
  if (n.kind === "file") return n;
  let cur = n;
  let name = n.name;
  while (cur.children!.length === 1 && cur.children![0]!.kind === "dir") {
    cur = cur.children![0]!;
    name += `/${cur.name}`;
  }
  return { ...cur, name, children: cur.children!.map(compact) };
}
