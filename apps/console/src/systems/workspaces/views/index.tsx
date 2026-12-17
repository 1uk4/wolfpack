"use client";
import { Bot, GitBranch, MessageSquare, Monitor, Server } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { groupByMachine, type MachineGroup, type WorkspaceInstance } from "../../../shared/workspaces/registry";
import { isMissingRoute } from "../../../shared/workspaces/live-hub";
import { totals } from "../../../shared/workspaces/changes-model";
import type { StoreSet } from "../../../shared/workspaces/events-store";
import { pinBadge } from "../../../shared/workspaces/pin";
import { pinToComposer } from "../../../shared/workspaces/pin-bus";
import { GroupTabs } from "../../../shared/shell/group-tabs";
import { StateBlock } from "../../../shared/ui/page";
import { PageLoader } from "../../../shared/ui/page-loader";
import { setLabel, setOptionLabel, useBackend, useRead, useWolfChanges } from "../hooks";
import { useDemo } from "./demo";
import { isDenied, type Backend } from "../hooks";
import { WorkspaceScope, toBranchNode } from "../scope";
import { BranchHealth } from "./branch-health";
import { ChangesPane, Counts } from "./changes-pane";
import { DiffView } from "./diff-view";
import { CleanupDialog, RebuildDialog } from "./ops";

type Scope = { kind: "base" } | { kind: "thread"; id: string };
const threadHref = (id: string) => `#/threads?id=${encodeURIComponent(id)}`;

function sums(sets: readonly StoreSet[]): { added: number; removed: number; files: number } {
	return totals(sets.flatMap((s) => s.files));
}

function RailRow({ icon: Icon, label, sub, active, depth, onClick }: { icon: typeof Bot; label: string; sub?: ReactNode; active: boolean; depth: number; onClick: () => void }): ReactNode {
	return (
		<button type="button" aria-current={active ? "true" : undefined} onClick={onClick} style={{ paddingLeft: 12 + depth * 14 }} className={`flex min-h-11 w-full items-start gap-2 rounded-lg py-1.5 pr-3 text-left text-sm hover:bg-accent ${active ? "bg-accent shadow-[inset_2px_0_0_var(--ring)]" : ""}`}>
			<Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
			<span className="min-w-0 flex-1">
				<span className="block truncate">{label}</span>
				{sub ? <span className="block truncate text-xs text-muted-foreground">{sub}</span> : null}
			</span>
		</button>
	);
}

function Rail({ groups, current, onPick, children }: { groups: MachineGroup[]; current: string; onPick: (id: string) => void; children: ReactNode }): ReactNode {
	return (
		<aside aria-label="Workspaces" style={{ paddingBottom: "calc(max(var(--chat-bar-reserve, 0px), var(--chat-bar-h, 0px)) + 1rem)" }} className="hidden w-64 shrink-0 overflow-auto border-r bg-card p-2 md:block">
			{groups.map((g) => (
				<div key={g.host}>
					<div className="flex items-center gap-1.5 px-2 pb-1 pt-3 text-xs text-muted-foreground">
						{g.host.startsWith("mac") ? <Monitor className="size-4" /> : <Server className="size-4" />}
						{g.host}
						{g.offline ? <span className="rounded border px-1 text-[11px]">offline</span> : null}
					</div>
					{g.instances.map((i) => (
						<div key={i.id}>
							<button type="button" aria-current={i.id === current ? "true" : undefined} onClick={() => onPick(i.id)} className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-accent ${i.id === current ? "bg-accent shadow-[inset_2px_0_0_var(--ring)]" : ""}`}>
								<GitBranch className="size-4 shrink-0 text-muted-foreground" />
								<span className="min-w-0 flex-1">
									<span className="block truncate font-mono text-[12.5px]">{i.workspace}</span>
									<span className="block truncate text-xs text-muted-foreground">{i.wolf}{i.presence === "offline" ? " · offline" : ""}</span>
								</span>
							</button>
							{i.id === current ? children : null}
						</div>
					))}
				</div>
			))}
		</aside>
	);
}

function Workbench({ backend, inst, groups, onPick }: { backend: Backend; inst: WorkspaceInstance; groups: MachineGroup[]; onPick: (id: string) => void }): ReactNode {
	const wolf = inst.wolf;
	const threads = useRead((s) => backend.threads(wolf, s), [backend, wolf]);
	const rows = useMemo(() => threads.data ?? [], [threads.data]);
	const ids = useMemo(() => rows.map((t) => t.id), [rows]);
	const ch = useWolfChanges(backend, threads.data ? wolf : null, ids);
	const [scope, setScope] = useState<Scope>(() => { const t = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("thread"); return t ? { kind: "thread", id: t } : { kind: "base" }; });
	const [setId, setSetId] = useState<string | null>(null);
	const [path, setPath] = useState<string | null>(null);
	const [dlg, setDlg] = useState<{ kind: "cleanup"; branch?: string } | { kind: "rebuild" } | null>(null);
	const [treeKick, setTreeKick] = useState(0);
	useEffect(() => { setSetId(null); setPath(null); }, [scope]);
	const baseTree = useRead(scope.kind === "base" && !threads.error ? (s) => backend.tree(wolf, inst.path, s) : null, [backend, wolf, inst.path, scope.kind, ch.treeStamp, treeKick]);
	const scopeTree = useMemo(() => (baseTree.data ? toBranchNode(baseTree.data, inst.path) : null), [baseTree.data, inst.path]);
	const listDir = useCallback((d: string) => backend.listDir(wolf, inst.path, d), [backend, wolf, inst.path]);
	const fetchFile = useCallback((p: string) => backend.file(wolf, inst.path, p), [backend, wolf, inst.path]);
	const mine = scope.kind === "thread" ? ch.sets.filter((s) => s.threadId === scope.id) : [];
	const current = mine.find((s) => s.id === setId) ?? mine[mine.length - 1] ?? null;
	const row = scope.kind === "thread" ? rows.find((t) => t.id === scope.id) : undefined;
	const all = totals(ch.sets.flatMap((s) => s.files));
	const baseRefs = [...new Set(ch.sets.map((s) => s.baseRef).filter((r): r is string => !!r))].join(", ");
	const topThreads = rows.filter((t) => !t.parentThreadId);
	const subs = rows.filter((t) => t.parentThreadId);
	const live = ch.liveAt > 0 && Date.now() - ch.liveAt < 12_000;
	const pick = (v: string) => setScope(v === "base" ? { kind: "base" } : { kind: "thread", id: v });

	const rail = (
		<Rail groups={groups} current={inst.id} onPick={onPick}>
			<RailRow icon={GitBranch} depth={1} label="base" sub="read-only files" active={scope.kind === "base"} onClick={() => setScope({ kind: "base" })} />
			{topThreads.map((t) => {
				const s = sums(ch.sets.filter((x) => x.threadId === t.id));
				return <RailRow key={t.id} icon={MessageSquare} depth={1} label={t.title} sub={<><span>{t.branch ?? ""} </span><Counts a={s.added} r={s.removed} /></>} active={scope.kind === "thread" && scope.id === t.id} onClick={() => setScope({ kind: "thread", id: t.id })} />;
			})}
			{subs.map((t) => {
				const s = sums(ch.sets.filter((x) => x.threadId === t.id));
				return <RailRow key={t.id} icon={Bot} depth={2} label={t.title} sub={<Counts a={s.added} r={s.removed} />} active={scope.kind === "thread" && scope.id === t.id} onClick={() => setScope({ kind: "thread", id: t.id })} />;
			})}
		</Rail>
	);

	let body: ReactNode;
	if (isMissingRoute(threads.error) || isMissingRoute(ch.error) || (scope.kind === "base" && isMissingRoute(baseTree.error))) {
		body = <StateBlock kind="empty" text="This wolf doesn't track workspace changes yet. It will after the next update." />;
	} else if (threads.error || ch.error) {
		const off = threads.offline || ch.offline;
		body = <StateBlock kind="error" text={off ? "This machine is offline." : "Workspace changes could not be loaded."} onRetry={() => { threads.refresh(); ch.refresh(); }} />;
	} else if (threads.loading || (ch.loading && ch.sets.length === 0 && ids.length > 0)) body = <PageLoader label="Loading workspace" caption="Loading workspace" />;
	else if (scope.kind === "base") {
		body = baseTree.error ? (
			isDenied(baseTree.error) ? <StateBlock kind="empty" text="Hidden for safety." /> : <StateBlock kind="error" text={baseTree.offline ? "This machine is offline." : "The branch tree could not be loaded."} onRetry={baseTree.refresh} />
		) : baseTree.data ? (
			<div style={{ paddingBottom: "calc(max(var(--chat-bar-reserve, 0px), var(--chat-bar-h, 0px)) + 1rem)" }} className="min-h-0 flex-1 overflow-auto">
				<WorkspaceScope tree={scopeTree!} root={inst.path} fetchFile={fetchFile} listDir={listDir} onPin={(p) => pinToComposer(pinBadge(p))} />
				<div className="flex items-center justify-between gap-2 px-4 pb-1 pt-4"><h2 className="text-xs font-medium text-muted-foreground">Branch health</h2><button type="button" onClick={() => setDlg({ kind: "cleanup" })} className="min-h-11 rounded-md border px-3 text-xs md:min-h-8">Clean up…</button></div>
				<BranchHealth tree={baseTree.data} onClean={(branch) => setDlg({ kind: "cleanup", branch })} />
			</div>
		) : <PageLoader label="Loading branch tree" caption="Loading branch tree" />;
	} else if (!current) body = <StateBlock kind="empty" text="No changes yet in this thread" />;
	else {
		const f = path ? current.files.find((x) => x.path === path) : undefined;
		body = (
			<div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
				<div style={{ paddingBottom: "calc(max(var(--chat-bar-reserve, 0px), var(--chat-bar-h, 0px)) + 1rem)" }} className={`min-h-0 min-w-0 overflow-auto border-b lg:w-[380px] lg:shrink-0 lg:border-b-0 lg:border-r ${path ? "max-lg:hidden" : ""}`}>
					<div className="space-y-1 border-b px-3 py-2.5">
						<div className="flex items-center justify-between gap-2">
							<span className="min-w-0 font-mono text-xs"><span className="block truncate" title={setLabel(current, rows)}>{setLabel(current, rows)}</span><span className="block truncate text-muted-foreground">{row?.branch ? `${row.branch} · ` : ""}vs {current.baseRef ?? "base"}</span></span>
							<a href={threadHref(current.threadId)} className="inline-flex min-h-11 shrink-0 items-center rounded-md border px-3 text-xs text-ring md:min-h-8">Open thread ↗</a>
						</div>
						<div className="text-xs"><Counts a={totals(current.files).added} r={totals(current.files).removed} /> <span className="text-muted-foreground">· {current.files.length} files · v{current.version}</span></div>
						{live ? <div role="status" className="flex items-center gap-1.5 text-xs"><span className="size-2 animate-pulse rounded-full bg-ring" />{row?.live ?? "changes arriving"}</div> : null}
						{mine.length > 1 ? (
							<select aria-label="Change set" value={current.id} onChange={(e) => setSetId(e.target.value)} className="min-h-11 w-full rounded-md border bg-transparent px-2 text-sm md:min-h-8">
								{mine.map((s) => <option key={s.id} value={s.id}>{setOptionLabel(s, ch.sets, rows)}</option>)}
							</select>
						) : null}
					</div>
					<ChangesPane files={current.files} selected={path} onOpen={setPath} onOpenThread={() => { window.location.hash = threadHref(current.threadId); }} />
				</div>
				<div className={`flex min-h-0 min-w-0 flex-1 flex-col ${path ? "" : "max-lg:hidden"}`}>
					{path && f ? <DiffView key={`${current.id}:${path}`} backend={backend} wolf={wolf} setId={current.id} path={path} counts={{ added: f.added, removed: f.removed }} onBack={() => setPath(null)} /> : <StateBlock kind="empty" text="Pick a file to see its diff." />}
				</div>
			</div>
		);
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col md:flex-row md:overflow-hidden">
			{rail}
			<div className="flex min-h-0 min-w-0 flex-1 flex-col md:overflow-hidden">
				<div className="px-4 pt-3">
					<div className="flex flex-wrap items-center gap-2">
						<h1 className="text-lg font-medium">{inst.workspace}</h1>
						<span className="rounded border px-1.5 text-xs text-muted-foreground">git</span>
						<span className="rounded border px-1.5 text-xs text-muted-foreground">{inst.host}</span>
						<span className="text-xs text-muted-foreground">{inst.wolf}</span>
						<button type="button" onClick={() => setDlg({ kind: "rebuild" })} className="ml-auto min-h-11 rounded-md border px-3 text-xs md:min-h-8">Rebuild…</button>
					</div>
					<p className="mb-2 mt-1 text-xs text-muted-foreground" data-testid="ws-stats">{inst.path} · {rows.length} open threads · {all.files.toLocaleString("en-US")} files changed in their change sets{baseRefs ? ` (vs ${baseRefs})` : ""} · <Counts a={all.added} r={all.removed} />{inst.manifestRef ? ` · ${inst.manifestRef}` : ""}</p>
					<div className="mb-2 flex flex-col gap-2 md:hidden">
						<select aria-label="Workspace" value={inst.id} onChange={(e) => onPick(e.target.value)} className="min-h-11 rounded-lg border bg-card px-3 text-sm">
							{groups.map((g) => <optgroup key={g.host} label={g.host}>{g.instances.map((i) => <option key={i.id} value={i.id}>{i.workspace} · {i.wolf}</option>)}</optgroup>)}
						</select>
						<select aria-label="Thread" value={scope.kind === "base" ? "base" : scope.id} onChange={(e) => pick(e.target.value)} className="min-h-11 rounded-lg border bg-card px-3 text-sm">
							<option value="base">base</option>
							{rows.map((t) => <option key={t.id} value={t.id}>{t.parentThreadId ? "↳ " : ""}{t.title}</option>)}
						</select>
					</div>
				</div>
				<div className="flex min-h-0 flex-1 flex-col border-t">{body}</div>
				{dlg?.kind === "cleanup" ? <CleanupDialog {...(dlg.branch ? { focus: dlg.branch } : {})} backend={backend} wolf={wolf} root={inst.path} onClose={() => setDlg(null)} onApplied={() => setTreeKick((n) => n + 1)} /> : null}
				{dlg?.kind === "rebuild" ? <RebuildDialog backend={backend} wolf={wolf} root={inst.path} onClose={() => setDlg(null)} /> : null}
			</div>
		</div>
	);
}

export function WorkspacesPage(): ReactNode {
	return (
		<div className="flex h-full min-h-0 flex-col">
			<GroupTabs group="work" current="workspaces" />
			<div className="flex min-h-0 flex-1 flex-col"><WorkspacesBody /></div>
		</div>
	);
}

function WorkspacesBody(): ReactNode {
	const backend = useBackend(useDemo());
	const reg = useRead((s) => backend.instances(s), [backend]);
	const [pick, setPick] = useState<string | null>(() => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("instance"));
	if (reg.error) return <StateBlock kind="error" text={reg.offline ? "The hub is offline." : "Workspaces could not be loaded."} onRetry={reg.refresh} />;
	if (!reg.data) return <PageLoader label="Loading workspaces" caption="Loading workspaces" />;
	const groups = groupByMachine(reg.data);
	const inst = reg.data.find((i) => i.id === pick) ?? groups[0]?.instances[0];
	if (!inst) return <StateBlock kind="empty" text="No workspaces registered yet." />;
	return (
		<div className="flex h-full min-h-0 flex-col md:overflow-hidden">
			{backend.demo ? <p className="bg-muted px-4 py-1 text-xs text-muted-foreground">Demo data: nothing here is real.</p> : null}
			<Workbench key={inst.id} backend={backend} inst={inst} groups={groups} onPick={setPick} />
		</div>
	);
}
