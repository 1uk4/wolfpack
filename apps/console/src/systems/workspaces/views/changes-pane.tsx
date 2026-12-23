"use client";
import { ChevronDown, ChevronRight, ExternalLink, List as ListIcon, ListTree, Pin } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { changeTree, filterFiles, statusCounts, type ChangeStatus, type FileChange, type TreeNode } from "../../../shared/workspaces/changes-model";
import { pinBadge } from "../../../shared/workspaces/pin";
import { pinToComposer } from "../../../shared/workspaces/pin-bus";
import { StateBlock } from "../../../shared/ui/page";

const CHIPS: { s: ChangeStatus; label: string }[] = [
  { s: "A", label: "Added" },
  { s: "M", label: "Modified" },
  { s: "D", label: "Deleted" },
];
const BADGE: Record<ChangeStatus, string> = {
  A: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  M: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  D: "bg-red-500/15 text-red-700 dark:text-red-300",
};
const base = (p: string) => p.split("/").pop() ?? p;
const dirOf = (p: string) => p.split("/").slice(0, -1).join("/");

export function Counts({ a, r }: { a: number; r: number }): ReactNode {
  return (
    <span className="shrink-0 font-mono text-xs tabular-nums">
      <span className="text-emerald-700 dark:text-emerald-300">+{a}</span> <span className="text-red-700 dark:text-red-300">−{r}</span>
    </span>
  );
}

function FileRow({
  f,
  label,
  selected,
  depth,
  onOpen,
  onOpenThread,
}: {
  f: FileChange;
  label: string;
  selected: boolean;
  depth: number;
  onOpen: (p: string) => void;
  onOpenThread?: () => void;
}): ReactNode {
  return (
    <li className={`group flex min-h-11 items-center border-b border-neutral-500/15 ${selected ? "bg-accent" : "hover:bg-accent/60"}`}>
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        title={f.path}
        onClick={() => onOpen(f.path)}
        style={{ paddingLeft: 12 + depth * 14 }}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 pr-2 text-left text-sm"
      >
        <span className={`inline-flex size-4 shrink-0 items-center justify-center rounded text-[10px] font-bold ${BADGE[f.status]}`}>{f.status}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {f.binary ? <span className="text-xs text-muted-foreground">binary</span> : <Counts a={f.added} r={f.removed} />}
      </button>
      {onOpenThread ? (
        <button
          type="button"
          aria-label="Open in thread"
          onClick={onOpenThread}
          className="inline-flex size-11 shrink-0 items-center justify-center text-muted-foreground opacity-100 hover:text-foreground md:opacity-0 md:group-hover:opacity-100"
        >
          <ExternalLink className="size-4" />
        </button>
      ) : null}
      <button
        type="button"
        aria-label={`Pin ${base(f.path)}`}
        onClick={() => pinToComposer(pinBadge({ path: f.path, startLine: 1, endLine: Math.max(1, f.added), added: f.added, removed: f.removed }))}
        className="inline-flex size-11 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
      >
        <Pin className="size-4" />
      </button>
    </li>
  );
}

function Node({
  n,
  depth,
  selected,
  onOpen,
  onOpenThread,
}: {
  n: TreeNode;
  depth: number;
  selected: string | null;
  onOpen: (p: string) => void;
  onOpenThread?: () => void;
}): ReactNode {
  const [open, setOpen] = useState(true);
  if (n.kind === "file") return <FileRow f={n.file!} label={n.name} depth={depth} selected={selected === n.path} onOpen={onOpen} onOpenThread={onOpenThread} />;
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        style={{ paddingLeft: 12 + depth * 14 }}
        className="flex min-h-11 w-full items-center gap-2 border-b border-neutral-500/15 pr-3 text-left text-sm hover:bg-accent/60"
      >
        {open ? <ChevronDown className="size-4 shrink-0" /> : <ChevronRight className="size-4 shrink-0" />}
        <span className="min-w-0 flex-1 truncate">{n.name}/</span>
        <Counts a={n.added} r={n.removed} />
      </button>
      {open ? (
        <ul>
          {n.children!.map((c) => (
            <Node key={c.path} n={c} depth={depth + 1} selected={selected} onOpen={onOpen} onOpenThread={onOpenThread} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** The changes of the selected set: a segmented List/Tree control, status chips, then grouped rows. */
export function ChangesPane({
  files,
  selected,
  onOpen,
  onOpenThread,
}: {
  files: readonly FileChange[];
  selected: string | null;
  onOpen: (path: string) => void;
  onOpenThread?: () => void;
}): ReactNode {
  const [mode, setMode] = useState<"list" | "tree">("list");
  const [statuses, setStatuses] = useState<ChangeStatus[]>([]);
  const [text, setText] = useState("");
  const shown = useMemo(() => filterFiles(files, { statuses, text }), [files, statuses, text]);
  const counts = statusCounts(files);
  const groups = useMemo(() => {
    const g = new Map<string, FileChange[]>();
    for (const f of [...shown].sort((a, b) => a.path.localeCompare(b.path))) g.set(dirOf(f.path), [...(g.get(dirOf(f.path)) ?? []), f]);
    return [...g];
  }, [shown]);
  if (files.length === 0) return <StateBlock kind="empty" text="No changes yet in this thread" />;
  const shownChips = CHIPS.filter((c) => counts[c.s] > 0).length > 1 ? CHIPS.filter((c) => counts[c.s] > 0) : [];
  const allOn = statuses.length === 0;
  return (
    <div className="flex min-w-0 flex-col">
      <div className="@container flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <div role="group" aria-label="View" className="inline-flex rounded-lg border bg-background p-0.5">
          {(
            [
              ["list", ListIcon, "List"],
              ["tree", ListTree, "Tree"],
            ] as const
          ).map(([m, Icon, label]) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 text-sm md:min-h-8 ${mode === m ? "bg-accent text-foreground" : "text-muted-foreground"}`}
            >
              <Icon className="size-4" />
              {label}
            </button>
          ))}
        </div>
        <input
          aria-label="Filter files"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Filter files"
          className="min-h-11 min-w-32 flex-1 rounded-md border bg-transparent px-3 text-sm md:min-h-8"
        />
        {shownChips.length > 0 ? (
          <div className="flex min-w-0 shrink-0 flex-wrap gap-1.5">
            <button
              type="button"
              aria-pressed={allOn}
              onClick={() => setStatuses([])}
              className={`inline-flex min-h-11 shrink-0 items-center rounded-full border px-3 text-xs md:min-h-7 ${allOn ? "border-ring bg-accent" : "text-muted-foreground"}`}
            >
              All {files.length}
            </button>
            {shownChips.map(({ s, label }) => {
              const on = statuses.includes(s);
              return (
                <button
                  key={s}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setStatuses(on ? statuses.filter((x) => x !== s) : [...statuses, s])}
                  className={`inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full border px-3 text-xs md:min-h-7 ${on ? "border-ring bg-accent" : "text-muted-foreground"}`}
                >
                  {label} <span className="text-muted-foreground">{counts[s]}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      {shown.length === 0 ? (
        <StateBlock kind="empty" text="No files match the filter." />
      ) : mode === "list" ? (
        <div aria-label="Changed files">
          {groups.map(([dir, fs]) => (
            <section key={dir}>
              <h4 className="sticky top-0 truncate bg-muted/60 px-3 py-1.5 font-mono text-[11.5px] text-muted-foreground">{dir || "."}/</h4>
              <ul>
                {fs.map((f) => (
                  <FileRow key={f.path} f={f} label={base(f.path)} depth={0} selected={selected === f.path} onOpen={onOpen} onOpenThread={onOpenThread} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <ul aria-label="Changed files">
          {changeTree(shown).map((n) => (
            <Node key={n.path} n={n} depth={0} selected={selected} onOpen={onOpen} onOpenThread={onOpenThread} />
          ))}
        </ul>
      )}
    </div>
  );
}
