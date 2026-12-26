"use client";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { InstanceSelect, TargetThreadButton, ThreadSelect, WolfSelect } from "./selector-row";
import { lastWorkspaceKey, pickDefaultInstance, threadsInWorkspace } from "../selection";
import { groupByMachine, wolfGroups, type MachineGroup, type WorkspaceInstance } from "../../../shared/workspaces/registry";
import { isMissingRoute } from "../../../shared/workspaces/live-hub";
import { totals } from "../../../shared/workspaces/changes-model";
import type { StoreSet } from "../../../shared/workspaces/events-store";
import { pinBadge } from "../../../shared/workspaces/pin";
import { pinToComposer } from "../../../shared/workspaces/pin-bus";
import { HeaderGroupSwitch } from "../../../shared/shell/group-tabs";
import { StateBlock } from "../../../shared/ui/page";
import { PageLoader } from "../../../shared/ui/page-loader";
import { setLabel, setOptionLabel, useBackend, useRead, useWolfChanges } from "../hooks";
import { useDemo } from "./demo";
import { isDenied, type Backend } from "../hooks";
import { WorkspaceScope, baseRepos } from "../scope";
import { GitBranch, MoreHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../shared/ui/dropdown-menu";
import { neighbourThread, useBarThread } from "../../../shared/panes/bar-thread";
import { useLayoutOptional, usePaneIndex } from "../../../shared/panes/pane-context";
import { useSystems } from "../../../shared/shell/systems-context";
import { Sheet } from "../../../shared/ui/sheet";
import { BranchHealth, attentionCount } from "./branch-health";
import { ChangesPane, Counts } from "./changes-pane";
import { DiffView } from "./diff-view";
import { CleanupDialog, RebuildDialog } from "./ops";

type Scope = { kind: "base" } | { kind: "thread"; id: string };
/** Writes the selection into the hash query so a reload, shared link or Back keeps it. */
function writeHash(patch: Record<string, string | null>): void {
  const [path, q = ""] = window.location.hash.split("?");
  const p = new URLSearchParams(q);
  for (const [k, v] of Object.entries(patch)) {
    if (v) p.set(k, v);
    else p.delete(k);
  }
  const qs = p.toString();
  window.location.hash = `${path}${qs ? `?${qs}` : ""}`;
}
/** Shortens a long path in the middle; the caller puts the full path in a tooltip. */
function midTruncate(p: string, max: number): string {
  return p.length <= max ? p : `${p.slice(0, Math.ceil(max * 0.4))}…${p.slice(p.length - Math.floor(max * 0.55))}`;
}
const threadHref = (id: string) => `#/threads?id=${encodeURIComponent(id)}`;

function sums(sets: readonly StoreSet[]): { added: number; removed: number; files: number } {
  return totals(sets.flatMap((s) => s.files));
}

function Workbench({
  backend,
  inst,
  groups,
  siblings,
  onPick,
  onTarget,
}: {
  backend: Backend;
  inst: WorkspaceInstance;
  groups: MachineGroup[];
  siblings: WorkspaceInstance[];
  onPick: (id: string) => void;
  onTarget?: ((threadId: string) => void) | undefined;
}): ReactNode {
  const layoutValue = useLayoutOptional();
  const paneIndex = usePaneIndex();
  const { systems } = useSystems();
  const beside = layoutValue && paneIndex !== null ? neighbourThread(layoutValue.layout, paneIndex, systems) : null;
  const wolf = inst.wolf;
  const threads = useRead((s) => backend.threads(wolf, s), [backend, wolf]);
  const rows = useMemo(() => threadsInWorkspace(threads.data ?? [], inst.workspace), [threads.data, inst.workspace]);
  const [repoRel, setRepoRel] = useState<string | undefined>(undefined);

  const ids = useMemo(() => rows.map((t) => t.id), [rows]);
  const ch = useWolfChanges(backend, threads.data ? wolf : null, ids, { workspace: inst.workspace, ids: rows.filter((t) => t.home).map((t) => t.id) });
  const [scope, setScope] = useState<Scope>(() => {
    const t = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("thread");
    return t ? { kind: "thread", id: t } : { kind: "base" };
  });
  const [setId, setSetId] = useState<string | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [dlg, setDlg] = useState<{ kind: "cleanup"; branch?: string } | { kind: "rebuild" } | null>(null);
  const [branchesOpen, setBranchesOpen] = useState(false);
  const [treeKick, setTreeKick] = useState(0);
  useEffect(() => {
    setSetId(null);
    setPath(null);
  }, [scope]);
  const baseTree = useRead(scope.kind === "base" && !threads.error ? (s) => backend.tree(wolf, inst.path, s) : null, [
    backend,
    wolf,
    inst.path,
    scope.kind,
    ch.treeStamp,
    treeKick,
  ]);
  // Linked worktrees are never repos here (see baseRepos); the Repo select appears only when several real repos remain.
  const repos = useMemo(() => baseRepos(baseTree.data, inst), [baseTree.data, inst]);
  const repoRels = repos.filter((r) => r.kind === "git").map((r) => r.rel);
  const ops = inst.repos === undefined || repoRels.length > 0;
  const cur = repos.find((r) => r.rel === repoRel) ?? repos[0];
  const repoPath = cur?.path ?? inst.path;
  const repo = repos.length > 1 ? cur?.rel : undefined;
  // Base shows the repo's own folders and files, no root node: the dropdowns above already name the wolf and workspace.
  const scopeTree = useMemo(
    () => (baseTree.data ? { kind: "base", branch: inst.workspace, path: repoPath, ...(cur?.stats ? { stats: cur.stats } : {}), children: [] } : null),
    [baseTree.data, inst.workspace, repoPath, cur],
  );
  const listDir = useCallback((d: string) => backend.listDir(wolf, repoPath, d), [backend, wolf, repoPath]);
  const fetchFile = useCallback((p: string) => backend.file(wolf, repoPath, p), [backend, wolf, repoPath]);
  const mine = scope.kind === "thread" ? ch.sets.filter((s) => s.threadId === scope.id) : [];
  const current = mine.find((s) => s.id === setId) ?? mine[mine.length - 1] ?? null;
  const row = scope.kind === "thread" ? rows.find((t) => t.id === scope.id) : undefined;
  const all = totals(ch.sets.flatMap((s) => s.files));
  const baseRefs = [...new Set(ch.sets.map((s) => s.baseRef).filter((r): r is string => !!r))].join(", ");
  const attention = baseTree.data ? attentionCount(baseTree.data) : 0;
  const live = ch.liveAt > 0 && Date.now() - ch.liveAt < 12_000;
  const pick = (v: string) => {
    setScope(v === "base" ? { kind: "base" } : { kind: "thread", id: v });
    writeHash({ instance: inst.id, thread: v === "base" ? null : v });
  };
  const options = rows.map((t) => {
    const s = sums(ch.sets.filter((x) => x.threadId === t.id));
    return {
      id: t.id,
      title: t.title,
      ...(t.home ? { home: true } : {}),
      ...(t.parentThreadId ? { parentThreadId: t.parentThreadId } : {}),
      added: s.added,
      removed: s.removed,
    };
  });

  let body: ReactNode;
  if (isMissingRoute(threads.error) || isMissingRoute(ch.error) || (scope.kind === "base" && isMissingRoute(baseTree.error))) {
    body = <StateBlock kind="empty" text="This wolf doesn't track workspace changes yet. It will after the next update." />;
  } else if (threads.error || ch.error) {
    const off = threads.offline || ch.offline;
    body = (
      <StateBlock
        kind="error"
        text={off ? "This machine is offline." : "Workspace changes could not be loaded."}
        onRetry={() => {
          threads.refresh();
          ch.refresh();
        }}
      />
    );
  } else if (threads.loading || (ch.loading && ch.sets.length === 0 && ids.length > 0))
    body = <PageLoader label="Loading workspace" caption="Loading workspace" />;
  else if (scope.kind === "base") {
    body = baseTree.error ? (
      isDenied(baseTree.error) ? (
        <StateBlock kind="empty" text="Hidden for safety." />
      ) : (
        <StateBlock kind="error" text={baseTree.offline ? "This machine is offline." : "The branch tree could not be loaded."} onRetry={baseTree.refresh} />
      )
    ) : baseTree.data ? (
      <div style={{ paddingBottom: "calc(max(var(--chat-bar-reserve, 0px), var(--chat-bar-h, 0px)) + 1rem)" }} className="min-h-0 flex-1 overflow-auto">
        <WorkspaceScope tree={scopeTree!} bare root={repoPath} fetchFile={fetchFile} listDir={listDir} onPin={(p) => pinToComposer(pinBadge(p))} />
      </div>
    ) : (
      <PageLoader label="Loading branch tree" caption="Loading branch tree" />
    );
  } else if (!current) body = <StateBlock kind="empty" text="No changes yet in this thread" />;
  else {
    const f = path ? current.files.find((x) => x.path === path) : undefined;
    body = (
      <div data-testid="ws-changes" className="@container flex min-h-0 min-w-0 flex-1 flex-col @4xl:flex-row">
        <div
          style={{ paddingBottom: "calc(max(var(--chat-bar-reserve, 0px), var(--chat-bar-h, 0px)) + 1rem)" }}
          className={`min-h-0 min-w-0 overflow-auto border-b @4xl:w-[440px] @4xl:shrink-0 @4xl:border-b-0 @4xl:border-r ${path ? "@max-4xl:hidden" : ""}`}
        >
          <div className={live ? "border-b px-3 py-2" : "hidden"}>
            {live ? (
              <div role="status" className="flex items-center gap-1.5 text-xs">
                <span className="size-2 animate-pulse rounded-full bg-ring" />
                {row?.live ?? "changes arriving"}
              </div>
            ) : null}
          </div>
          <ChangesPane
            files={current.files}
            selected={path}
            onOpen={setPath}
            onOpenThread={() => {
              window.location.hash = threadHref(current.threadId);
            }}
          />
        </div>
        <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${path ? "" : "@max-4xl:hidden"}`}>
          {path && f ? (
            <DiffView
              key={`${current.id}:${path}`}
              backend={backend}
              wolf={wolf}
              setId={current.id}
              path={path}
              counts={{ added: f.added, removed: f.removed }}
              onBack={() => setPath(null)}
            />
          ) : (
            <StateBlock kind="empty" text="Pick a file to see its diff." />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div data-testid="ws-header" className="sticky top-0 z-20 shrink-0 border-b bg-background px-3 pt-3">
          <div data-testid="ws-row-1" className="grid grid-cols-2 gap-2 @md:flex @md:flex-wrap @md:items-center">
            <WolfSelect groups={wolfGroups(groups)} current={inst.id} wolf={inst.wolf} onPick={(id) => onPick(`pick-wolf:${id}`)} />
            <InstanceSelect instances={siblings} current={inst.id} onPick={onPick} />
            {beside && onTarget ? <TargetThreadButton onPress={() => onTarget(beside)} /> : null}
          </div>
          <div data-testid="ws-row-2" className="mt-2 flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1 @md:flex-initial">
              <ThreadSelect wolf={wolf} threads={options} value={scope.kind === "base" ? "base" : scope.id} onPick={pick} />
            </div>
            {current && scope.kind === "thread" ? (
              <a
                href={threadHref(current.threadId)}
                className="hidden min-h-11 shrink-0 items-center rounded-md border px-3 text-xs text-ring @2xl:inline-flex md:min-h-8"
              >
                Open thread ↗
              </a>
            ) : null}
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {ops && repoRels.length > 1 ? (
                <select
                  aria-label="Repo"
                  value={cur?.rel}
                  onChange={(e) => setRepoRel(e.target.value)}
                  className="min-h-11 max-w-32 truncate rounded-md border bg-transparent px-2 text-xs md:min-h-8"
                >
                  {repoRels.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              ) : null}
              {scope.kind === "base" && baseTree.data ? (
                <button
                  type="button"
                  onClick={() => setBranchesOpen(true)}
                  className="hidden min-h-11 items-center gap-1.5 rounded-md border px-3 text-xs @2xl:inline-flex md:min-h-8"
                >
                  <GitBranch aria-hidden="true" className="size-4" />
                  Branches
                  {attention > 0 ? (
                    <span data-testid="branches-count" className="rounded-full bg-muted px-1.5 text-[11px]">
                      {attention}
                    </span>
                  ) : null}
                </button>
              ) : null}
              {ops ? (
                <button
                  type="button"
                  onClick={() => setDlg({ kind: "rebuild" })}
                  className="hidden min-h-11 rounded-md border px-3 text-xs @2xl:inline-flex md:min-h-8 items-center"
                >
                  Rebuild…
                </button>
              ) : null}
              <div className="@2xl:hidden">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label="More actions"
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border hover:bg-accent md:min-h-8"
                  >
                    <MoreHorizontal aria-hidden="true" className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" aria-label="Actions">
                    {scope.kind === "base" && baseTree.data ? (
                      <DropdownMenuItem onSelect={() => setBranchesOpen(true)}>Branches{attention > 0 ? ` (${attention})` : ""}</DropdownMenuItem>
                    ) : null}
                    {current && scope.kind === "thread" ? (
                      <DropdownMenuItem
                        onSelect={() => {
                          window.location.hash = threadHref(current.threadId);
                        }}
                      >
                        Open thread
                      </DropdownMenuItem>
                    ) : null}
                    {ops ? <DropdownMenuItem onSelect={() => setDlg({ kind: "rebuild" })}>Rebuild…</DropdownMenuItem> : null}
                    {ops ? <DropdownMenuItem onSelect={() => setDlg({ kind: "cleanup" })}>Clean up…</DropdownMenuItem> : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </div>
          {scope.kind === "base" ? (
            <p className="mb-2 mt-1.5 flex min-w-0 gap-1 text-xs text-muted-foreground" data-testid="ws-stats">
              <span className="min-w-0 truncate font-mono" title={repoPath}>
                {midTruncate(repoPath, 56)}
              </span>
              {scopeTree?.stats && scopeTree.stats.files > 0 ? (
                <span className="hidden shrink-0 @md:inline">
                  · git · {scopeTree.stats!.files.toLocaleString("en-US")} files · {scopeTree.stats!.lines.toLocaleString("en-US")} lines
                  {scopeTree.stats!.lines > 0 ? ` · test ${Math.round((scopeTree.stats!.testLines / scopeTree.stats!.lines) * 100)}%` : ""}
                </span>
              ) : null}
            </p>
          ) : current && scope.kind === "thread" ? (
            <div
              data-testid="ws-stats"
              title={`${rows.length} open threads · ${all.files.toLocaleString("en-US")} files changed${baseRefs ? ` (vs ${baseRefs})` : ""} · +${all.added} −${all.removed}`}
              className="mb-2 mt-1.5 flex min-w-0 items-center gap-2 text-xs"
            >
              <span className="shrink-0">
                <span className="text-muted-foreground">vs {current.baseRef ?? "base"} · </span>
                <Counts a={totals(current.files).added} r={totals(current.files).removed} />{" "}
                <span className="text-muted-foreground">
                  · {current.files.length} {current.files.length === 1 ? "file" : "files"} · v{current.version}
                </span>
              </span>
              {mine.length > 1 ? (
                <select
                  aria-label="Change set"
                  value={current.id}
                  onChange={(e) => setSetId(e.target.value)}
                  className="min-h-11 min-w-0 max-w-full flex-1 rounded-md border bg-transparent px-2 text-sm md:min-h-8"
                >
                  {mine.map((s) => (
                    <option key={s.id} value={s.id}>
                      {setOptionLabel(s, ch.sets, rows)}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          ) : (
            <p className="mb-2 mt-1.5 min-w-0 truncate text-xs text-muted-foreground" data-testid="ws-stats" title={inst.path}>
              {rows.length} open threads · {all.files.toLocaleString("en-US")} files changed{baseRefs ? ` (vs ${baseRefs})` : ""} ·{" "}
              <Counts a={all.added} r={all.removed} />
            </p>
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col">{body}</div>
        <Sheet
          open={branchesOpen}
          onClose={() => setBranchesOpen(false)}
          title="Branch health"
          footer={
            ops ? (
              <button type="button" onClick={() => setDlg({ kind: "cleanup" })} className="min-h-11 rounded-md border px-3 text-xs md:min-h-8">
                Clean up…
              </button>
            ) : undefined
          }
        >
          {baseTree.data ? <BranchHealth tree={baseTree.data} onClean={ops ? (branch) => setDlg({ kind: "cleanup", branch }) : undefined} /> : null}
        </Sheet>
        {dlg?.kind === "cleanup" ? (
          <CleanupDialog
            {...(dlg.branch ? { focus: dlg.branch } : {})}
            backend={backend}
            wolf={wolf}
            root={inst.path}
            {...(repo ? { repo } : {})}
            onClose={() => setDlg(null)}
            onApplied={() => setTreeKick((n) => n + 1)}
          />
        ) : null}
        {dlg?.kind === "rebuild" ? (
          <RebuildDialog backend={backend} wolf={wolf} root={inst.path} {...(repo ? { repo } : {})} onClose={() => setDlg(null)} />
        ) : null}
      </div>
    </div>
  );
}

/** `currentWolf` overrides the wolf of the thread the page was opened from. */
export function WorkspacesPage({ currentWolf }: { currentWolf?: string } = {}): ReactNode {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <HeaderGroupSwitch group="work" current="workspaces" />
      <div className="flex min-h-0 flex-1 flex-col">
        <WorkspacesBody {...(currentWolf ? { currentWolf } : {})} />
      </div>
    </div>
  );
}

function WorkspacesBody({ currentWolf }: { currentWolf?: string }): ReactNode {
  const bar = useBarThread();
  const ctxWolf = currentWolf ?? (bar ? bar.split("/")[0] : undefined);
  const backend = useBackend(useDemo());
  const reg = useRead((s) => backend.instances(s), [backend]);
  const [nonce, setNonce] = useState(0);
  const [pick, setPick] = useState<string | null>(() => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("instance"));
  if (reg.error) return <StateBlock kind="error" text={reg.offline ? "The hub is offline." : "Workspaces could not be loaded."} onRetry={reg.refresh} />;
  if (!reg.data) return <PageLoader label="Loading workspaces" caption="Loading workspaces" />;
  const groups = groupByMachine(reg.data);
  const all = reg.data;
  const first = (ctxWolf ? all.find((i) => i.wolf === ctxWolf) : undefined) ?? groups[0]?.instances[0];
  const chosen = all.find((i) => i.id === pick);
  const ofWolf = (w: string) => all.filter((i) => i.wolf === w).sort((a, b) => a.workspace.localeCompare(b.workspace));
  const last = (w: string) => {
    try {
      return window.localStorage.getItem(lastWorkspaceKey(w)) ?? undefined;
    } catch {
      return undefined;
    }
  };
  const inst = chosen ?? (first ? pickDefaultInstance(ofWolf(first.wolf), last(first.wolf), undefined) : undefined);
  // A stored workspace that no longer exists fell back to another one: drop the stale key.
  if (!chosen && first && inst && last(first.wolf) && last(first.wolf) !== inst.workspace) {
    try {
      window.localStorage.removeItem(lastWorkspaceKey(first.wolf));
    } catch {
      /* storage unavailable */
    }
  }
  if (!inst) return <StateBlock kind="empty" text="No workspaces registered yet." />;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {backend.demo ? <p className="bg-muted px-4 py-1 text-xs text-muted-foreground">Demo data: nothing here is real.</p> : null}
      <Workbench
        key={`${inst.id}:${nonce}`}
        backend={backend}
        inst={inst}
        groups={groups}
        siblings={ofWolf(inst.wolf)}
        onPick={(id) => {
          // A "pick-wolf:<instance id>" pick comes from the Wolf dropdown: open that wolf's default workspace.
          let target = id;
          if (id.startsWith("pick-wolf:")) {
            const w = all.find((i) => i.id === id.slice(10))?.wolf;
            const d = w ? pickDefaultInstance(ofWolf(w), last(w), undefined) : undefined;
            if (d) target = d.id;
          }
          const t = all.find((i) => i.id === target);
          if (t) {
            try {
              window.localStorage.setItem(lastWorkspaceKey(t.wolf), t.workspace);
            } catch {
              /* storage unavailable */
            }
          }
          writeHash({ instance: target, thread: null });
          setPick(target);
        }}
        onTarget={async (threadId) => {
          // The thread's wolf is the wire-id prefix; its workspace is the `workspaceName` of its row in that wolf's thread list.
          // A home thread ("*"), an unknown row or an unmatched name leaves the wolf's default workspace: wolf and thread scope still switch.
          const w = threadId.includes("/") ? threadId.slice(0, threadId.indexOf("/")) : inst.wolf;
          const mine = ofWolf(w);
          let t = mine.find((i) => i.id === inst.id) ?? pickDefaultInstance(mine, last(w), undefined);
          try {
            const name = (await backend.threads(w)).find((r) => r.id === threadId)?.workspaceName;
            t = mine.find((i) => i.workspace === name) ?? t;
          } catch {
            /* keep the default */
          }
          if (!t) return;
          writeHash({ instance: t.id, thread: threadId });
          setPick(t.id);
          setNonce((n) => n + 1);
        }}
      />
    </div>
  );
}
