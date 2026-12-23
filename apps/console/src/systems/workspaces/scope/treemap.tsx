"use client";
import { ChevronUp } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { layoutTreemap } from "./layout";
import { entriesToNodes, findNode, testRatio, type ListDir, type ScopeNode } from "./model";

/** Treemap of the children of a directory: area = lines (or files); click a directory to drill in. */
export function Treemap({
  root,
  onOpenDir,
  listDir,
  onOpenFile,
}: {
  root: ScopeNode;
  onOpenDir?: (n: ScopeNode) => void;
  listDir?: ListDir;
  onOpenFile?: (path: string) => void;
}): ReactNode {
  const [by, setBy] = useState<"lines" | "files">("lines");
  const [trail, setTrail] = useState<string[]>([]);
  const [lazy, setLazy] = useState<Record<string, ScopeNode[]>>({});
  const [err, setErr] = useState<string | null>(null);
  const curPath = trail[trail.length - 1] ?? "";
  const cur = (trail.length && !listDir ? findNode(root, curPath) : undefined) ?? root;
  useEffect(() => {
    if (!listDir || lazy[curPath]) return;
    setErr(null);
    listDir(curPath).then(
      (r) => setLazy((m) => ({ ...m, [curPath]: entriesToNodes(r) })),
      (e: unknown) => setErr(e instanceof Error ? e.message : "Could not list"),
    );
  }, [listDir, curPath, lazy]);
  const shown = listDir ? (lazy[curPath] ?? []) : cur.children;
  const rects = layoutTreemap(shown, (n) => n[by], 100, 100);
  const btn = "inline-flex min-h-11 items-center rounded-md border border-neutral-500/30 px-3 text-sm hover:bg-neutral-500/10";
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 px-4">
      <div className="flex flex-wrap items-center gap-2">
        {trail.length ? (
          <button type="button" aria-label="Up one level" className={btn} onClick={() => setTrail(trail.slice(0, -1))}>
            <ChevronUp className="size-4" />
          </button>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
          {curPath || cur.name} · area = {by}
        </span>
        {(["lines", "files"] as const).map((k) => (
          <button key={k} type="button" aria-pressed={by === k} className={`${btn} ${by === k ? "bg-neutral-500/15" : ""}`} onClick={() => setBy(k)}>
            {k === "lines" ? "Lines" : "Files"}
          </button>
        ))}
      </div>
      <div className="relative h-vp-60 min-h-72 w-full overflow-hidden rounded-md border border-neutral-500/20" role="group" aria-label="Treemap">
        {rects.length === 0 ? (
          <p role={err ? "alert" : "status"} className="p-4 text-sm text-muted-foreground">
            {err ?? (listDir && !lazy[curPath] ? "Loading…" : "Nothing to show")}
          </p>
        ) : null}
        {rects.map(({ item, x, y, w, h }) => {
          const ratio = testRatio(item);
          return (
            <button
              key={item.path}
              type="button"
              data-cell={item.name}
              onClick={() => {
                if (item.isDir === false) onOpenFile?.(item.path);
                else if (listDir || item.children.length) {
                  setTrail([...trail, item.path]);
                  onOpenDir?.(item);
                }
              }}
              className="absolute overflow-hidden border border-background bg-primary/10 p-1 text-left text-xs hover:bg-primary/20"
              style={{ left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%`, opacity: ratio === null ? 1 : 0.75 + Math.min(ratio, 1) * 0.25 }}
            >
              <span className="block truncate">{item.name}</span>
              <span className="block truncate text-muted-foreground">{item[by].toLocaleString()}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
