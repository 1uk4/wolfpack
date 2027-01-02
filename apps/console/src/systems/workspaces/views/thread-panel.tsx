"use client";
import { isMissingRoute } from "../../../shared/workspaces/live-hub";
import { ArrowLeft, Bot, ExternalLink, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { totals } from "../../../shared/workspaces/changes-model";
import type { StoreSet } from "../../../shared/workspaces/events-store";
import { StateBlock } from "../../../shared/ui/page";
import { PageLoader } from "../../../shared/ui/page-loader";
import type { SlotProps } from "../../../shared/manifest";
import { useHasPaneHeader } from "../../../shared/panes/pane-header";
import { setPanelLive } from "./panel-live";
import { setLabel, useBackend, useRead, useWolfChanges } from "../hooks";
import { useDemo } from "./demo";
import { ChangesPane, Counts } from "./changes-pane";
import { DiffView } from "./diff-view";
import { SCROLL_ROOM } from "../../../shared/chat-bar/bar-reserve";

const IconBtn = "inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground";

/** True when the wolf has no changes route yet (404 / not_found): a plain notice, not a failure. */
export { isMissingRoute };

/** The sets of a thread, parents first and each sub-agent set right under the set it came from. Pure. */
export function orderSets(sets: readonly StoreSet[]): { set: StoreSet; depth: number }[] {
  const ids = new Set(sets.map((s) => s.id));
  const roots = sets.filter((s) => !s.parentSetId || !ids.has(s.parentSetId));
  const out: { set: StoreSet; depth: number }[] = [];
  const walk = (s: StoreSet, depth: number) => {
    out.push({ set: s, depth });
    for (const c of sets.filter((x) => x.parentSetId === s.id)) walk(c, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  return out;
}

export function OpenLink({ href }: { href: string }): ReactNode {
  return (
    <a
      href={href}
      aria-label="Open in Workspaces"
      className="mr-2 inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md px-3 text-xs text-ring hover:bg-accent"
    >
      <ExternalLink className="size-4" />
      <span className="max-md:sr-only">Open in Workspaces</span>
    </a>
  );
}

/** The Workspace panel beside a thread: only this thread's change sets (and its sub-agents'), files with +/-, a file's diff, pin, and a link to the full page. `sheet` is the phone's full-screen form. */
export function ThreadWorkspacePanel({ wolf, threadId, onClose, sheet }: SlotProps["thread.workspace"]): ReactNode {
  const backend = useBackend(useDemo());
  const threads = useRead((s) => backend.threads(wolf, s), [backend, wolf]);
  const ids = useMemo(() => [threadId, ...(threads.data ?? []).filter((t) => t.parentThreadId === threadId).map((t) => t.id)], [threads.data, threadId]);
  const insts = useRead((s) => backend.instances(s), [backend]);
  const ch = useWolfChanges(backend, threads.data || threads.error ? wolf : null, ids);
  const rows = useMemo(() => orderSets(ch.sets), [ch.sets]);
  const [setId, setSetId] = useState<string | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const current = rows.find((r) => r.set.id === setId)?.set ?? rows[0]?.set ?? null;
  const file = current && path ? current.files.find((f) => f.path === path) : undefined;
  const inst = insts.data?.find((i) => i.wolf === wolf);
  const live = ch.liveAt > 0 && Date.now() - ch.liveAt < 12_000;
  const hasPaneHeader = useHasPaneHeader();
  const ownHeader = !(sheet && hasPaneHeader);
  useEffect(() => {
    if (sheet) setPanelLive(live);
  }, [sheet, live]);
  const titleOf = (s: StoreSet): string => setLabel(s, threads.data);
  const href = `#/workspaces?${inst ? `instance=${encodeURIComponent(inst.id)}&` : ""}thread=${encodeURIComponent(threadId)}${backend.demo ? "&demo=1" : ""}`;

  let body: ReactNode;
  if (isMissingRoute(ch.error ?? threads.error))
    body = <StateBlock kind="empty" text="This wolf doesn't track workspace changes yet. It will after the next update." />;
  else if (ch.error)
    body = <StateBlock kind="error" text={ch.offline ? "This machine is offline." : "Workspace changes could not be loaded."} onRetry={ch.refresh} />;
  else if (ch.loading && rows.length === 0) body = <PageLoader label="Loading changes" caption="Loading changes" />;
  else if (!current) body = <StateBlock kind="empty" text="No changes yet in this thread" />;
  else if (path && file)
    body = (
      <DiffView
        key={`${current.id}:${path}`}
        backend={backend}
        wolf={wolf}
        setId={current.id}
        path={path}
        counts={{ added: file.added, removed: file.removed }}
        onBack={() => setPath(null)}
        alwaysBack
      />
    );
  else
    body = (
      <div className="min-h-0 flex-1 overflow-auto" data-bar-room="" style={{ paddingBottom: SCROLL_ROOM }}>
        {rows.length > 1 ? (
          <ul aria-label="Change sets" className="border-b">
            {rows.map(({ set: s, depth }) => {
              const t = totals(s.files);
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    aria-current={s.id === current.id ? "true" : undefined}
                    onClick={() => {
                      setSetId(s.id);
                      setPath(null);
                    }}
                    style={{ paddingLeft: 12 + depth * 16 }}
                    className={`flex min-h-11 w-full items-center gap-2 pr-3 text-left text-sm hover:bg-accent/60 ${s.id === current.id ? "bg-accent" : ""}`}
                  >
                    {s.parentSetId ? <Bot className="size-4 shrink-0 text-muted-foreground" /> : null}
                    <span className="min-w-0 flex-1 truncate">{titleOf(s)}</span>
                    <Counts a={t.added} r={t.removed} />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2 text-xs">
          <span className="min-w-0 truncate font-mono text-muted-foreground">
            vs {current.baseRef ?? "base"} · v{current.version}
          </span>
          <Counts a={totals(current.files).added} r={totals(current.files).removed} />
        </div>
        <ChangesPane files={current.files} selected={path} onOpen={setPath} />
      </div>
    );

  return (
    <section
      aria-label="Workspace"
      className={`flex min-h-0 min-w-0 flex-col bg-card ${sheet ? "h-full w-full" : "h-full w-[460px] max-w-full shrink-0 border-l"}`}
    >
      {ownHeader ? (
        <div className="flex items-center gap-1 border-b px-1">
          {sheet ? (
            <button type="button" aria-label="Back" className={IconBtn} onClick={onClose}>
              <ArrowLeft className="size-4" />
            </button>
          ) : null}
          <h2 className="min-w-0 flex-1 truncate px-2 text-sm font-medium">Workspace</h2>
          {live ? (
            <span role="status" className="flex items-center gap-1.5 text-xs">
              <span className="size-2 animate-pulse rounded-full bg-ring" />
              live
            </span>
          ) : null}
          <OpenLink href={href} />
          {sheet ? null : (
            <button type="button" aria-label="Close workspace panel" className={IconBtn} onClick={onClose}>
              <X className="size-4" />
            </button>
          )}
        </div>
      ) : null}
      {body}
    </section>
  );
}
