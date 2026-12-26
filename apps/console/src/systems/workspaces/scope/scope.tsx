"use client";
import { useMemo, useState, type ReactNode } from "react";
import { AnnotatedTree } from "./annotated-tree";
import { FileViewer, type FileData, type Pin } from "./file-viewer";
import { buildScope, type BranchNode, type ListDir } from "./model";
import { Treemap } from "./treemap";

/** Base scope: annotated tree or treemap of a worktree, and a read-only viewer for a file path. */
export function WorkspaceScope({
  tree,
  root,
  fetchFile,
  onPin,
  listDir,
  bare,
}: {
  tree: BranchNode;
  bare?: boolean;
  root: string;
  fetchFile: (relPath: string) => Promise<FileData>;
  onPin?: (p: Pin) => void;
  listDir?: ListDir;
}): ReactNode {
  const scope = useMemo(() => buildScope(tree), [tree]);
  const [view, setView] = useState<"tree" | "treemap">("tree");
  const [file, setFile] = useState("");
  const [draft, setDraft] = useState("");
  const btn = "inline-flex min-h-11 items-center rounded-md border border-neutral-500/30 px-3 text-sm hover:bg-neutral-500/10";
  return (
    <div className="flex w-full min-w-0 flex-col gap-3" data-root={root}>
      <div className="flex flex-wrap items-center gap-2 px-4">
        {(["tree", "treemap"] as const).map((v) => (
          <button key={v} type="button" aria-pressed={view === v} className={`${btn} ${view === v ? "bg-neutral-500/15" : ""}`} onClick={() => setView(v)}>
            {v === "tree" ? "Tree" : "Treemap"}
          </button>
        ))}
        <form
          className="flex min-w-0 max-w-xl flex-1 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setFile(draft.trim());
          }}
        >
          <input
            aria-label="Open file"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="path/to/file.ts"
            className="min-h-11 min-w-0 flex-1 rounded-md border border-neutral-500/30 bg-transparent px-3 font-mono text-sm"
          />
          <button type="submit" className={btn}>
            Open
          </button>
        </form>
      </div>
      {view === "tree" ? (
        <AnnotatedTree
          root={scope}
          bare={bare}
          listDir={listDir}
          onOpenFile={(p) => {
            setFile(p);
            setDraft(p);
          }}
        />
      ) : (
        <Treemap
          root={scope}
          listDir={listDir}
          onOpenFile={(p) => {
            setFile(p);
            setDraft(p);
          }}
        />
      )}
      {file ? <FileViewer path={file} fetchFile={fetchFile} onPin={onPin} /> : null}
    </div>
  );
}
