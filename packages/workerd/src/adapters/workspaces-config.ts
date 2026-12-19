import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";

/** The `worktree:` block of wolf.yaml (root, autosquash), as workerd needs it to resolve the workspaces root. */
export function readWorkspacesConfig(file: string): { workspaces?: { root?: string; autosquash?: boolean } } | null {
  try {
    const doc = parseYaml(readFileSync(file, "utf8")) as { worktree?: { root?: unknown; autosquash?: unknown } } | null;
    const w = doc?.worktree;
    if (!w || typeof w !== "object" || Array.isArray(w)) return null;
    return { workspaces: { ...(typeof w.root === "string" ? { root: w.root } : {}), ...(w.autosquash === true ? { autosquash: true } : {}) } };
  } catch {
    return null;
  }
}
