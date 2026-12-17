"use client";
import { ChevronDown, ChevronRight, FileText, Folder, List as ListIcon, ListTree } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { changeTree, filterFiles, statusCounts, totals, type ChangeStatus, type FileChange, type TreeNode } from "../../../core/workspaces/changes-model";
import { StateBlock } from "../../../shared/ui/page";

const CHIPS: { s: ChangeStatus; label: string }[] = [{ s: "A", label: "Added" }, { s: "M", label: "Modified" }, { s: "D", label: "Deleted" }];
const BADGE: Record<ChangeStatus, string> = { A: "text-emerald-300", M: "text-amber-300", D: "text-red-300" };

function Counts({ a, r }: { a: number; r: number }): ReactNode {
	return (
		<span className="shrink-0 tabular-nums text-xs">
			<span className="text-emerald-300">+{a}</span> <span className="text-red-300">−{r}</span>
		</span>
	);
}

function FileRow({ f, label, selected, depth, onOpen }: { f: FileChange; label: string; selected: boolean; depth: number; onOpen: (p: string) => void }): ReactNode {
	return (
		<li>
			<button type="button" aria-current={selected ? "true" : undefined} onClick={() => onOpen(f.path)} style={{ paddingLeft: 12 + depth * 14 }} className={`flex min-h-11 w-full items-center gap-2 pr-3 text-left text-sm hover:bg-accent ${selected ? "bg-accent" : ""}`}>
				<span className={`w-4 shrink-0 font-mono text-xs ${BADGE[f.status]}`}>{f.status}</span>
				<FileText className="size-4 shrink-0 text-muted-foreground" />
				<span className="min-w-0 flex-1 truncate">{label}</span>
				{f.binary ? <span className="text-xs text-muted-foreground">binary</span> : <Counts a={f.added} r={f.removed} />}
			</button>
		</li>
	);
}

function Node({ n, depth, selected, onOpen }: { n: TreeNode; depth: number; selected: string | null; onOpen: (p: string) => void }): ReactNode {
	const [open, setOpen] = useState(true);
	if (n.kind === "file") return <FileRow f={n.file!} label={n.name} depth={depth} selected={selected === n.path} onOpen={onOpen} />;
	return (
		<li>
			<button type="button" aria-expanded={open} onClick={() => setOpen(!open)} style={{ paddingLeft: 12 + depth * 14 }} className="flex min-h-11 w-full items-center gap-2 pr-3 text-left text-sm hover:bg-accent">
				{open ? <ChevronDown className="size-4 shrink-0" /> : <ChevronRight className="size-4 shrink-0" />}
				<Folder className="size-4 shrink-0 text-muted-foreground" />
				<span className="min-w-0 flex-1 truncate">{n.name}</span>
				<span className="text-xs text-muted-foreground">{n.fileCount}</span>
				<Counts a={n.added} r={n.removed} />
			</button>
			{open ? <ul>{n.children!.map((c) => <Node key={c.path} n={c} depth={depth + 1} selected={selected} onOpen={onOpen} />)}</ul> : null}
		</li>
	);
}

/** The changes of the selected set: totals, filter chips, a flat List or a folder Tree. */
export function ChangesPane({ files, selected, onOpen }: { files: readonly FileChange[]; selected: string | null; onOpen: (path: string) => void }): ReactNode {
	const [mode, setMode] = useState<"list" | "tree">("list");
	const [statuses, setStatuses] = useState<ChangeStatus[]>([]);
	const [text, setText] = useState("");
	const shown = useMemo(() => filterFiles(files, { statuses, text }), [files, statuses, text]);
	const tot = totals(files);
	const counts = statusCounts(files);
	if (files.length === 0) return <StateBlock kind="empty" text="No changes yet." />;
	return (
		<div className="flex min-w-0 flex-col">
			<div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
				<span>{tot.files} files</span>
				<Counts a={tot.added} r={tot.removed} />
				<span className="ml-auto flex gap-1">
					{([["list", ListIcon, "List"], ["tree", ListTree, "Tree"]] as const).map(([m, Icon, label]) => (
						<button key={m} type="button" aria-label={label} aria-pressed={mode === m} onClick={() => setMode(m)} className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded ${mode === m ? "bg-accent text-foreground" : ""}`}>
							<Icon className="size-4" />
						</button>
					))}
				</span>
			</div>
			<div className="flex flex-wrap items-center gap-2 px-3 pb-2">
				{CHIPS.map(({ s, label }) => {
					const on = statuses.includes(s);
					return (
						<button key={s} type="button" aria-pressed={on} onClick={() => setStatuses(on ? statuses.filter((x) => x !== s) : [...statuses, s])} className={`inline-flex min-h-11 items-center gap-1 rounded-full border px-3 text-xs ${on ? "border-ring bg-accent" : ""}`}>
							{label} <span className="text-muted-foreground">{counts[s]}</span>
						</button>
					);
				})}
				<input aria-label="Filter files" value={text} onChange={(e) => setText(e.target.value)} placeholder="Filter files" className="min-h-11 min-w-0 flex-1 rounded border bg-transparent px-3 text-sm" />
			</div>
			{shown.length === 0 ? (
				<StateBlock kind="empty" text="No files match the filter." />
			) : mode === "list" ? (
				<ul aria-label="Changed files">{shown.map((f) => <FileRow key={f.path} f={f} label={f.path} depth={0} selected={selected === f.path} onOpen={onOpen} />)}</ul>
			) : (
				<ul aria-label="Changed files">{changeTree(shown).map((n) => <Node key={n.path} n={n} depth={0} selected={selected} onOpen={onOpen} />)}</ul>
			)}
		</div>
	);
}
