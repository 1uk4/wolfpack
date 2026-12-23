import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const DEFAULT_IGNORES = ["node_modules", "dist", ".git", ".turbo", "coverage", ".next", "build", ".pnpm-store", ".pnpm"];

function globToRegex(glob: string): { re: RegExp; anchored: boolean } {
  let g = glob.replace(/\/+$/, "");
  const anchored = g.startsWith("/") || g.includes("/");
  g = g.replace(/^\//, "");
  let out = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === "*") {
      if (g[i + 1] === "*") {
        out += ".*";
        i++;
        if (g[i + 1] === "/") i++;
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return { re: new RegExp(`^${out}$`), anchored };
}

export interface IgnoreOptions {
  root: string;
  extraGlobs?: string[];
  /** Roots (absolute) of nested child sets; evaluated on each call. */
  childRoots?: () => string[];
}

/** Returns a predicate over absolute paths: true when the path must not be tracked. */
export function createIgnore(opts: IgnoreOptions): (absPath: string) => boolean {
  // Rules load on first use, so opening a set does no filesystem work.
  let rules: ReturnType<typeof globToRegex>[] | undefined;
  const load = () => {
    const globs = [...DEFAULT_IGNORES];
    try {
      for (const line of readFileSync(join(opts.root, ".gitignore"), "utf8").split("\n")) {
        const t = line.trim();
        if (t && !t.startsWith("#") && !t.startsWith("!")) globs.push(t);
      }
    } catch {
      /* no .gitignore */
    }
    globs.push(...(opts.extraGlobs ?? []));
    return globs.map(globToRegex);
  };
  return (absPath) => {
    rules ??= load();
    for (const c of opts.childRoots?.() ?? []) if (absPath === c || absPath.startsWith(c + sep)) return true;
    const rel = relative(opts.root, absPath);
    if (!rel || rel === ".." || rel.startsWith(".." + sep)) return false;
    const segs = rel.split(sep);
    for (let i = 0; i < segs.length; i++) {
      const prefix = segs.slice(0, i + 1).join("/");
      for (const r of rules) {
        if (r.anchored ? r.re.test(prefix) : r.re.test(segs[i]!)) return true;
      }
    }
    return false;
  };
}
