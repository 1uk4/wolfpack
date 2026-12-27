"use client";
import { ChevronDown, ChevronRight, File, Folder } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { entriesToNodes, testRatio, type ListDir, type ScopeNode } from "./model";

export function relativeDay(ms: number | undefined, now = Date.now()): string {
  if (!ms) return "";
  const d = Math.floor((now - ms) / 86_400_000);
  return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d}d ago`;
}

/** Path relative to the worktree root for listDir: the root node is "". */
function rel(node: ScopeNode, isRoot: boolean): string {
  return isRoot ? "" : node.path;
}

function Row({
  node,
  depth,
  isRoot,
  bare,
  listDir,
  onOpenFile,
}: {
  node: ScopeNode;
  depth: number;
  isRoot: boolean;
  bare?: boolean;
  listDir?: ListDir;
  onOpenFile?: (path: string) => void;
}): ReactNode {
  const [open, setOpen] = useState(isRoot);
  const [lazy, setLazy] = useState<ScopeNode[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const isFile = node.isDir === false;
  const kids = lazy ?? node.children;
  const can = !isFile && (!!listDir || kids.length > 0);
  const ratio = testRatio(node);
  useEffect(() => {
    if (!open || !listDir || isFile || lazy !== null) return;
    let live = true;
    listDir(rel(node, isRoot)).then(
      (r) => {
        if (live) setLazy(entriesToNodes(r));
      },
      (e: unknown) => {
        if (live) setErr(e instanceof Error ? e.message : "Could not list");
      },
    );
    return () => {
      live = false;
    };
  }, [open, listDir, isFile, lazy, node, isRoot]);
  const toggle = () => setOpen(!open);
  return (
    <li>
      {bare
        ? null
        : (() => {
            const cols = (
              <>
                {node.flags.map((f) => (
                  <span key={f} className="rounded border border-neutral-500/30 px-1 text-xs text-muted-foreground">
                    {f}
                  </span>
                ))}
                <span className="hidden w-20 text-right text-xs text-muted-foreground sm:block">{isFile ? "" : `${node.files.toLocaleString()} files`}</span>
                <span className="w-20 text-right text-xs">{node.lines.toLocaleString()}</span>
                <span className="hidden w-24 text-right text-xs text-muted-foreground sm:block">
                  {ratio === null ? "" : `test ${Math.round(ratio * 100)}%`}
                </span>
                <span className="hidden w-20 text-right text-xs text-muted-foreground md:block">{relativeDay(node.lastChange)}</span>
              </>
            );
            const pad = { paddingLeft: 8 + depth * 16 };
            if (isFile) {
              return (
                <div className="flex min-h-11 items-center gap-2 px-2 text-sm" style={pad}>
                  <File className="size-4 shrink-0 text-muted-foreground" />
                  {onOpenFile ? (
                    <button type="button" className="min-h-11 min-w-0 flex-1 truncate text-left hover:underline" onClick={() => onOpenFile(node.path)}>
                      {node.name}
                    </button>
                  ) : (
                    <span className="min-w-0 flex-1 truncate">{node.name}</span>
                  )}
                  {cols}
                </div>
              );
            }
            return (
              <button
                type="button"
                aria-label={open ? `Collapse ${node.name}` : `Expand ${node.name}`}
                aria-expanded={can ? open : undefined}
                disabled={!can}
                onClick={toggle}
                className="flex min-h-11 w-full items-center gap-2 px-2 text-left text-sm hover:bg-neutral-500/5 disabled:opacity-60"
                style={pad}
              >
                {open ? <ChevronDown className="size-4 shrink-0" /> : <ChevronRight className="size-4 shrink-0" />}
                <Folder className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{node.name}</span>
                {cols}
              </button>
            );
          })()}
      {open && err ? (
        <p role="alert" className="px-4 text-xs text-destructive">
          {err}
        </p>
      ) : null}
      {open && can ? (
        <ul>
          {kids.map((c) => (
            <Row key={c.path} node={c} depth={bare ? depth : depth + 1} isRoot={false} listDir={listDir} onOpenFile={onOpenFile} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** Directory tree annotated with files, lines, test share, last change and health flags. With `listDir` it expands lazily and files open on click. */
export function AnnotatedTree({
  root,
  bare,
  listDir,
  onOpenFile,
}: {
  root: ScopeNode;
  bare?: boolean;
  listDir?: ListDir;
  onOpenFile?: (path: string) => void;
}): ReactNode {
  return (
    <ul aria-label="Directory tree" className="w-full divide-y divide-neutral-500/10">
      <Row node={root} depth={0} isRoot bare={bare} listDir={listDir} onOpenFile={onOpenFile} />
    </ul>
  );
}
