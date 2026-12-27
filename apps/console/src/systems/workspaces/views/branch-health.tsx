"use client";
import type { ReactNode } from "react";

interface Health {
  name: string;
  branch: string;
  stats?: { ahead: number; behind: number };
  health?: { merged?: boolean; stale?: boolean; dirty?: boolean };
  safeToDelete?: boolean;
  children?: Health[];
}
const FLAGS = [
  ["merged", "merged"],
  ["stale", "stale"],
  ["dirty", "dirty"],
] as const;

/** Drops nodes without a branch (the workspace root) and a child repeating its parent's branch (the base worktree under its workspace node): their children move up. */
function rowsOf(n: Health, parent: string | undefined, depth: number): { n: Health; depth: number }[] {
  const kind = (n as { kind?: string }).kind;
  if (kind === "folder") return [];
  const bases = kind === "workspace" ? (n.children ?? []).filter((c) => (c as { kind?: string }).kind === "base") : [];
  if (bases.length > 1) {
    return (n.children ?? []).flatMap((c) => {
      if ((c as { kind?: string }).kind !== "base") return rowsOf(c, parent, depth);
      const path = (c as { path?: string }).path ?? "";
      const head = {
        ...c,
        branch: typeof c.branch === "string" && c.branch ? c.branch : (path.split("/").filter(Boolean).pop() ?? "repo"),
        children: [],
        stats: undefined,
        health: undefined,
        safeToDelete: false,
      } as Health;
      return [{ n: head, depth }, ...(c.children ?? []).flatMap((k) => rowsOf(k, undefined, depth + 1))];
    });
  }
  const own = typeof n.branch === "string" && n.branch !== "" && n.branch !== parent;
  const kids = (n.children ?? []).flatMap((c) => rowsOf(c, own ? n.branch : parent, own ? depth + 1 : depth));
  return own ? [{ n, depth }, ...kids] : kids;
}

/** Number of branches needing attention: dirty, merged, stale or safe to delete. */
export function attentionCount(tree: Record<string, unknown>): number {
  return rowsOf(tree as unknown as Health, undefined, 0).filter(({ n }) => n.health?.dirty || n.health?.merged || n.health?.stale || n.safeToDelete).length;
}

function Row({ n, depth, onClean }: { n: Health; depth: number; onClean?: ((path: string) => void) | undefined }): ReactNode {
  return (
    <li
      style={{ paddingLeft: 4 + depth * 16 }}
      className="flex min-h-11 flex-wrap items-center gap-2 border-b border-neutral-500/15 py-1 pr-1 text-sm md:min-h-8"
    >
      <span title={(n as { path?: string }).path} className="min-w-0 truncate font-mono text-xs">
        {n.branch}
      </span>
      {n.stats && (n.stats.ahead > 0 || n.stats.behind > 0) ? (
        <span className="text-xs text-muted-foreground">
          ↑{n.stats.ahead} ↓{n.stats.behind}
        </span>
      ) : null}
      {FLAGS.filter(([k]) => n.health?.[k]).map(([k, l]) => (
        <span key={k} className="rounded border px-1.5 text-[11px] text-muted-foreground">
          {l}
        </span>
      ))}
      {n.safeToDelete ? (
        <span className="rounded border border-emerald-500/40 px-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">safe to delete</span>
      ) : null}
      {n.safeToDelete && onClean ? (
        <button type="button" onClick={() => onClean(n.branch)} className="ml-auto min-h-11 rounded-md border px-2 text-xs md:min-h-7">
          Clean up…
        </button>
      ) : null}
    </li>
  );
}

/** Branch tree with its health flags (merged, stale, dirty, safe to delete); the annotated tree of the scope component replaces it. */
export function BranchHealth({ tree, onClean }: { tree: Record<string, unknown>; onClean?: (branch: string) => void }): ReactNode {
  return (
    <ul aria-label="Branches">
      {rowsOf(tree as unknown as Health, undefined, 0).map(({ n, depth }, i) => (
        <Row key={`${n.branch}\u0000${i}`} n={n} depth={depth} onClean={onClean} />
      ))}
    </ul>
  );
}
