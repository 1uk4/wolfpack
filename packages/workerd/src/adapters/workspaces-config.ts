import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";

/** `worktree.root` of a wolf.yaml, the only key workerd uses (to resolve the workspaces root); null when absent or unreadable. */
export function readWorkspacesConfig(file: string): { workspaces: { root?: string } } | null {
  try {
    const doc = parseYaml(readFileSync(file, "utf8")) as { worktree?: { root?: unknown } } | null;
    const w = doc?.worktree;
    if (!w || typeof w !== "object" || Array.isArray(w)) return null;
    return { workspaces: typeof w.root === "string" ? { root: w.root } : {} };
  } catch {
    return null;
  }
}
