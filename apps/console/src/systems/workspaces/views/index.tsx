"use client";
import { Bot, FolderTree, GitBranch, MessageSquare, Server } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useWolfThreads } from "../../../shared/query/frame-hooks";
import { PageHeader, StateBlock } from "../../../shared/ui/page";
import { useFileFetcher, useMachines, useTree, useWolfChanges } from "../hooks";
import { WorkspaceScope } from "../scope";
import { ChangesPane } from "./changes-pane";
import { DiffView } from "./diff-view";

type Sel = { kind: "base" } | { kind: "thread"; id: string };

function RailItem({ icon: Icon, label, active, onClick, depth = 0 }: { icon: typeof Bot; label: string; active: boolean; onClick: () => void; depth?: number }): ReactNode {
	return (
		<button type="button" aria-current={active ? "true" : undefined} onClick={onClick} style={{ paddingLeft: 12 + depth * 14 }} className={`flex min-h-11 w-full items-center gap-2 pr-3 text-left text-sm hover:bg-accent ${active ? "bg-accent" : ""}`}>
			<Icon className="size-4 shrink-0 text-muted-foreground" />
			<span className="min-w-0 truncate">{label}</span>
		</button>
	);
}

function Workbench({ wolf }: { wolf: string }): ReactNode {
	const threads = useWolfThreads(wolf);
	const rows = threads.data ?? [];
	const ids = useMemo(() => rows.map((t) => t.id), [rows]);
	const { sets, treeStamp, loading, error, offline } = useWolfChanges(wolf, ids);
	const [sel, setSel] = useState<Sel>({ kind: "base" });
	const [setId, setSetId] = useState<string | null>(null);
	const [path, setPath] = useState<string | null>(null);
	const mine = sel.kind === "thread" ? sets.filter((s) => s.threadId === sel.id) : [];
	const current = mine.find((s) => s.id === setId) ?? mine[mine.length - 1] ?? null;
	const root = sets[0]?.root ?? null;
	const tree = useTree(wolf, sel.kind === "base" ? root : null);
	const fetchFile = useFileFetcher(wolf, root ?? "");
	useEffect(() => { void tree.refresh(); }, [treeStamp]); // eslint-disable-line react-hooks/exhaustive-deps
	useEffect(() => { setSetId(null); setPath(null); }, [sel]);

	const threadRows = rows.filter((t) => !t.parentThreadId);
	const subRows = rows.filter((t) => t.parentThreadId);
	const rail = (
		<nav aria-label="Workspace" className="flex min-w-0 flex-col border-b md:w-64 md:shrink-0 md:border-b-0 md:border-r">
			<RailItem icon={GitBranch} label={`Base · ${wolf}`} active={sel.kind === "base"} onClick={() => setSel({ kind: "base" })} />
			<h3 className="px-3 pt-3 text-xs uppercase text-muted-foreground">Threads</h3>
			{threadRows.map((t) => <RailItem key={t.id} icon={MessageSquare} label={t.title} depth={1} active={sel.kind === "thread" && sel.id === t.id} onClick={() => setSel({ kind: "thread", id: t.id })} />)}
			{subRows.length > 0 ? <h3 className="px-3 pt-3 text-xs uppercase text-muted-foreground">Sub-agents</h3> : null}
			{subRows.map((t) => <RailItem key={t.id} icon={Bot} label={t.title} depth={1} active={sel.kind === "thread" && sel.id === t.id} onClick={() => setSel({ kind: "thread", id: t.id })} />)}
		</nav>
	);

	let body: ReactNode;
	if (offline) body = <StateBlock kind="error" text="This machine is offline." />;
	else if (error) body = <StateBlock kind="error" text="Workspace changes could not be loaded." />;
	else if (sel.kind === "base") {
		body = !root ? <StateBlock kind={loading ? "loading" : "empty"} text={loading ? "Loading workspace" : "No workspace root known yet."} />
			: tree.error ? <StateBlock kind="error" text="The branch tree could not be loaded." onRetry={() => void tree.refresh()} />
			: tree.data ? <WorkspaceScope tree={tree.data} root={root} fetchFile={fetchFile} onPin={(p) => void import("../../../core/workspaces/pin-bus").then(async (b) => b.pinToComposer((await import("../../../core/workspaces/pin")).pinBadge({ ...p, added: 0, removed: 0 })))} />
			: <StateBlock kind="loading" text="Loading branch tree" />;
	} else if (loading && mine.length === 0) body = <StateBlock kind="loading" text="Loading changes" />;
	else if (!current) body = <StateBlock kind="empty" text="This thread has no change sets." />;
	else {
		body = (
			<div className="flex min-w-0 flex-1 flex-col lg:flex-row">
				<div className="min-w-0 border-b lg:w-96 lg:shrink-0 lg:border-b-0 lg:border-r">
					{mine.length > 1 ? (
						<select aria-label="Change set" value={current.id} onChange={(e) => setSetId(e.target.value)} className="m-3 min-h-11 rounded border bg-transparent px-2 text-sm">
							{mine.map((s) => <option key={s.id} value={s.id}>{`${s.id} · v${s.version}${s.parentSetId ? ` (from ${s.parentSetId})` : ""}`}</option>)}
						</select>
					) : null}
					<ChangesPane files={current.files} selected={path} onOpen={setPath} />
				</div>
				<div className="min-w-0 flex-1">{path ? <DiffView wolf={wolf} setId={current.id} path={path} /> : <StateBlock kind="empty" text="Pick a file to see its diff." />}</div>
			</div>
		);
	}
	return (
		<div className="flex min-h-0 flex-1 flex-col md:flex-row">
			{rail}
			<div className="flex min-w-0 flex-1 flex-col">{body}</div>
		</div>
	);
}

export function WorkspacesPage(): ReactNode {
	const machines = useMachines();
	const [wolf, setWolf] = useState<string | null>(null);
	if (machines.error) return <StateBlock kind="error" text="Machines could not be loaded." onRetry={() => void machines.refresh()} />;
	if (!machines.data) return <StateBlock kind="loading" text="Loading workspaces" />;
	const active = wolf ?? machines.data[0]?.wolves[0] ?? null;
	return (
		<div className="flex h-full min-h-0 flex-col">
			<PageHeader title="Workspaces" note="Live changes by machine, thread and sub-agent" />
			<div className="flex flex-wrap gap-x-4 px-4 py-2">
				{machines.data.map((m) => (
					<div key={m.machine} className="flex flex-wrap items-center gap-1">
						<Server className="size-4 text-muted-foreground" />
						<span className="text-xs text-muted-foreground">{m.machine}</span>
						{m.wolves.map((w) => (
							<button key={w} type="button" aria-pressed={w === active} onClick={() => setWolf(w)} className={`inline-flex min-h-11 items-center gap-1 rounded-full border px-3 text-sm ${w === active ? "border-ring bg-accent" : ""}`}>
								<FolderTree className="size-4" />
								{w}
							</button>
						))}
					</div>
				))}
			</div>
			{active ? <Workbench key={active} wolf={active} /> : <StateBlock kind="empty" text="No wolves yet." />}
		</div>
	);
}
