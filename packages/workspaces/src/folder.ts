/** Folder workspaces (ADR 0119 §5): a non-git workspace works in its own folder under the wolf root, created on first use. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

export interface FolderWorkspace {
  path: string;
  /** True when this call created the folder. */
  created: boolean;
}

/** Where a folder workspace lives. Rejects ids that could escape the workspaces folder. */
export function folderWorkspacePath(root: string, id: string): string {
  if (!NAME_RE.test(id)) throw new Error(`invalid workspace id "${id}": lower-alnum and hyphens only`);
  return join(root, "workspaces", id);
}

/** Create `<root>/workspaces/<id>/` and its `.wolfpack/workspace.json` marker. Idempotent; never touches existing files. */
export function ensureFolderWorkspace(root: string, id: string): FolderWorkspace {
  const path = folderWorkspacePath(root, id);
  const created = !existsSync(path);
  mkdirSync(join(path, ".wolfpack"), { recursive: true });
  const marker = join(path, ".wolfpack", "workspace.json");
  if (!existsSync(marker)) writeFileSync(marker, JSON.stringify({ id }) + "\n");
  return { path, created };
}
