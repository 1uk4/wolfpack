"use client";
// The memory body shared by the Memory page and the thread aside: pool, Consolidate/Promote, observations (nested, with blocked causes), topics,
// and, with a thread, its Context row, the bound task's Record and the observation feed. Theme tokens only.
import { ChevronRight, Info } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useFeatureChildIds } from "../../../shared/query/frame-hooks";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { observationInThread } from "../../../shared/panel-scope";
import { QueryView } from "../../../shared/query/query-view";
import { hashRoute } from "../../../shared/manifest";
import { goTo } from "../../../shared/shell/route-seam";
import { Chip, List, Row, StateBlock } from "../../../shared/ui/page";
import { Button, IconButton } from "../../../shared/ui/button";
import { BusyButton } from "../../../shared/ui/busy-button";
import { Section as UiSection } from "../../../shared/ui/layout";
import { Tabs } from "../../../shared/ui/tabs";
import { KbMarkdown } from "../../../shared/ui/kb-markdown";
import {
  BUSY_TEXT,
  CONSOLIDATE_IDLE,
  CONSOLIDATE_POLL_MS,
  PROMOTE_IDLE,
  SECTION_INFO,
  bannerOf,
  blockedLabel,
  buildMemoryTreeRows,
  consolidateAnswerState,
  consolidateBusy,
  consolidateLine,
  consolidatePolling,
  formatTopicSize,
  groupObservations,
  parentToFetch,
  pendingWarning,
  promoteBusy,
  promoteLine,
  promoteStartedState,
  reconcileConsolidate,
  reconcilePromote,
  recordView,
  sortedTopics,
  sourceLabels,
  topicChip,
  topicsHeader,
  workApiWarning,
  poolSummary,
  type ConsolidateState,
  type GroupInfo,
  type PromoteState,
} from "../../../shared/memory-models";
import {
  useBoundItem,
  useCompact,
  useConsolidate,
  useKeepLocal,
  useMachineKeys,
  useMemoryNode,
  useMemoryObservations,
  useMemoryStatus,
  useMemoryTopics,
  useMemoryTree,
  usePromote,
  useThreadContext,
  useWorkRecord,
  type Status,
} from "../hooks";
import {
  NEEDS_KEY_NOTE,
  SECTIONS,
  keyNoteShown,
  recordText,
  memoryActionsHidden,
  contextReading,
  denCount,
  feedOf,
  poolReading,
  stuckNote,
  type Section,
} from "../model";

export interface MemoryBodyProps {
  wolf: string;
  section: Section;
  setSection: (s: Section) => void;
  node: string | null;
  setNode: (id: string | null) => void;
  /** Set inside a thread: adds the Context row, the bound task's Record and the feed. */
  threadId?: string;
  /** A feature in scope: Observations highlights that feature's rows and its tasks' (nothing is hidden). */
  feature?: string;
}

export function MemoryBody({ wolf, section, setSection, node, setNode, threadId, feature }: MemoryBodyProps): ReactNode {
  const status = useMemoryStatus(wolf);
  const keys = useMachineKeys();
  const [consolidate, setConsolidate] = useState<ConsolidateState>(CONSOLIDATE_IDLE);
  const [promote, setPromote] = useState<PromoteState>(PROMOTE_IDLE);
  const refresh = status.refresh;
  const last = useRef(0);
  useEffect(() => {
    setConsolidate(CONSOLIDATE_IDLE);
    setPromote(PROMOTE_IDLE);
  }, [wolf]);
  useEffect(() => {
    const s = status.data;
    if (!s) return;
    setConsolidate((c) => reconcileConsolidate(c, s));
    setPromote((p) => reconcilePromote(p, s));
  }, [status.data]);
  // No v1 memory event exists yet (topic `memory.observations` is not emitted): the status is read again every 5 s while a job runs, and on window focus (at most every 5 s).
  useEffect(() => {
    if (!consolidatePolling(consolidate) && promote.phase !== "running") return;
    const t = setInterval(() => void refresh(), CONSOLIDATE_POLL_MS);
    return () => clearInterval(t);
  }, [consolidate, promote.phase, refresh]);
  useEffect(() => {
    const on = (): void => {
      if (document.visibilityState === "visible" && Date.now() - last.current >= 5000) {
        last.current = Date.now();
        void refresh();
      }
    };
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, [refresh]);
  return (
    <>
      {threadId ? <ContextSection threadId={threadId} /> : null}
      <QueryView inline load={loadOf(status)} loadingText="Loading memory status…" onRetry={refresh}>
        {(s) => (
          <>
            <Pool
              wolf={wolf}
              status={s}
              hideActions={memoryActionsHidden(keys.data, s.pool)}
              consolidate={consolidate}
              promote={promote}
              setConsolidate={setConsolidate}
              setPromote={setPromote}
            />
            {threadId && !bannerOf(s) ? <ThreadItem wolf={wolf} threadId={threadId} /> : null}
            <Tabs
              variant="segmented"
              label="Memory section"
              className="px-4 py-2"
              value={section}
              onChange={(id) => setSection(id as Section)}
              items={SECTIONS.map((id) => ({
                id,
                label: (
                  <span className="capitalize">
                    {id}
                    <span title={SECTION_INFO[id]} aria-label={`About ${id}`} className="ml-1 inline-block align-middle">
                      <Info className="size-3.5" aria-hidden />
                    </span>
                  </span>
                ),
              }))}
            />
            {bannerOf(s) ? (
              <StateBlock kind="empty" text="Nothing to show while memory is off." />
            ) : section === "observations" ? (
              <Observations feature={feature} wolf={wolf} node={node} setNode={setNode} status={s} />
            ) : (
              <TopicsSection wolf={wolf} />
            )}
          </>
        )}
      </QueryView>
    </>
  );
}

/** ME-01.1/07.2: the thread's context (tokens against the window, compactions) and Compact. Absent until the context is known. */
export function ContextSection({ threadId }: { threadId: string }): ReactNode {
  const ctx = useThreadContext(threadId);
  const compact = useNoticed(useCompact());
  if (!ctx.data) return null;
  const r = contextReading(ctx.data);
  return (
    <section className="flex flex-col gap-1 px-4 pb-2" title="Thread context" aria-label="Context">
      <div className="flex items-center gap-2">
        <span className={`shrink-0 font-mono text-xs ${r.due ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}>{r.label}</span>
        <div className="h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-foreground/10">
          {r.fill !== null ? <div className="h-full bg-foreground/60" style={{ width: `${r.fill * 100}%` }} /> : null}
        </div>
        <BusyButton
          variant="outline"
          size="sm"
          busy={compact.busy}
          disabled={ctx.data.compacting === true}
          onClick={() => {
            void compact.run({ threadId }, "").then(() => ctx.refresh());
          }}
        >
          Compact
        </BusyButton>
      </div>
      {ctx.data.compacting ? (
        <p className="text-xs text-muted-foreground">Summarising…</p>
      ) : r.detail ? (
        <p className="text-xs text-muted-foreground">{r.detail}</p>
      ) : null}
      {compact.notice && !compact.notice.ok ? (
        <p role="alert" className="text-xs text-red-700 dark:text-red-400">
          {compact.notice.text}
        </p>
      ) : null}
    </section>
  );
}

/** ME-04.9: the Record of the item this thread is bound to; an empty Record shows the parent's, marked "from <title>". Bind-this-thread (ME-04.10) needs a v1 bind op that does not exist yet. */
function ThreadItem({ wolf, threadId }: { wolf: string; threadId: string }): ReactNode {
  const bound = useBoundItem(threadId);
  const own = useWorkRecord(bound.data ?? null);
  const parentId = own.data ? parentToFetch(own.data) : null;
  const parent = useWorkRecord(parentId);
  const [view, setView] = useState<"item" | "feed">(() => {
    try {
      return localStorage.getItem("wolfpack.memory-panel.view.v1") === "feed" ? "feed" : "item";
    } catch {
      return "item";
    }
  });
  const pick = (v: "item" | "feed"): void => {
    setView(v);
    try {
      localStorage.setItem("wolfpack.memory-panel.view.v1", v);
    } catch {
      /* private mode */
    }
  };
  const shown = own.data ? recordView(own.data, parent.data ?? null) : null;
  return (
    <section className="flex flex-col gap-2 px-4 pt-2" aria-label="Thread task">
      <Tabs
        variant="segmented"
        label="Thread view"
        value={view}
        onChange={(id) => pick(id as "item" | "feed")}
        items={[
          { id: "item", label: "Task" },
          { id: "feed", label: "Feed" },
        ]}
      />
      {view === "feed" ? (
        <Feed wolf={wolf} />
      ) : !bound.data ? (
        <p className="text-xs text-muted-foreground">This thread is not bound to a task.</p>
      ) : !shown ? (
        <StateBlock
          inline
          kind={own.error ? "error" : "loading"}
          text={own.error ? "Could not load the task." : "Loading the task…"}
          onRetry={own.error ? () => void own.refresh() : undefined}
        />
      ) : (
        <div className="flex min-w-0 flex-col gap-1 break-words">
          <div className="flex min-w-0 items-center gap-2">
            <strong className="min-w-0 text-sm">{shown.title}</strong>
            {own.data ? <Chip>{own.data.stage}</Chip> : null}
          </div>
          {shown.inheritedFrom ? <p className="text-xs text-muted-foreground">from {shown.inheritedFrom.title}</p> : null}
          {recordText(shown.record).trim() ? (
            <KbMarkdown text={recordText(shown.record)} onLink={(h) => goTo(hashRoute(h))} />
          ) : (
            <p className="text-xs text-muted-foreground">No Record yet.</p>
          )}
        </div>
      )}
    </section>
  );
}

/** ME-04.4: observations headed for a Record or the pool, newest first, capped at 100. The wolf's pool carries no thread id and no memory event exists yet, so this is the wolf's feed, read with the status. */
function Feed({ wolf }: { wolf: string }): ReactNode {
  const obs = useMemoryObservations(wolf);
  const tree = useMemoryTree(wolf);
  const titles = useMemo(() => titlesOf(tree.data), [tree.data]);
  return (
    <QueryView inline load={loadOf(obs)} loadingText="Loading the feed…" onRetry={obs.refresh}>
      {(o) => {
        const items = feedOf(o.observations, titles);
        if (items.length === 0) return <StateBlock kind="empty" text="No observations yet." />;
        return (
          <ul aria-label="Observation feed" className="flex flex-col gap-2">
            {items.map((i) => (
              <li key={i.key} className="text-xs">
                <div className="text-muted-foreground">
                  {i.at} · {i.destination}
                </div>
                <div className="line-clamp-3 whitespace-pre-wrap break-words">{i.summary}</div>
              </li>
            ))}
          </ul>
        );
      }}
    </QueryView>
  );
}

function titlesOf(tree: ReturnType<typeof useMemoryTree>["data"]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!tree) return out;
  for (const r of buildMemoryTreeRows(tree)) {
    if (r.kind !== "feature") continue;
    if (r.title && r.title !== r.id) out[r.id] = r.title;
    for (const t of r.tasks) if (t.title && t.title !== t.id) out[t.id] = t.title;
  }
  return out;
}

function Pool({
  wolf,
  status,
  hideActions,
  consolidate,
  promote,
  setConsolidate,
  setPromote,
}: {
  wolf: string;
  status: Status;
  hideActions: boolean;
  consolidate: ConsolidateState;
  promote: PromoteState;
  setConsolidate: (s: ConsolidateState) => void;
  setPromote: (s: PromoteState) => void;
}): ReactNode {
  const banner = bannerOf(status);
  const reading = poolReading(status.pool);
  const pool = poolSummary(status.pool);
  const cons = useNoticed(useConsolidate());
  const prom = useNoticed(usePromote());
  const active = status.state === "live" || status.state === "sandbox";
  const blocked = !active || promoteBusy(promote) || consolidateBusy(consolidate);
  const line = consolidateLine(consolidate);
  const pline = promoteLine(promote);
  const note = cons.notice ?? prom.notice;
  return (
    <div className="px-4">
      <UiSection
        title="Pool"
        className="gap-2"
        bodyClassName="gap-2"
        actions={
          hideActions ? (
            keyNoteShown(hideActions, status.pool) ? (
              <span className="text-xs text-muted-foreground">{NEEDS_KEY_NOTE}</span>
            ) : null
          ) : (
            <div className="flex gap-2">
              <BusyButton
                variant="outline"
                size="sm"
                busy={consolidateBusy(consolidate)}
                disabled={blocked}
                title={promoteBusy(promote) ? BUSY_TEXT : undefined}
                onClick={() => {
                  setConsolidate({ phase: "starting" });
                  void cons
                    .run({ wolf }, "", (r) => setConsolidate(consolidateAnswerState(r)))
                    .then((ok) => {
                      if (!ok) setConsolidate(CONSOLIDATE_IDLE);
                    });
                }}
              >
                {consolidateBusy(consolidate) ? "Consolidating…" : "Consolidate"}
              </BusyButton>
              <Button
                variant="outline"
                size="sm"
                disabled={blocked}
                onClick={() => {
                  setPromote({ phase: "starting" });
                  void prom
                    .run({ wolf }, "", (r) => setPromote(promoteStartedState(r)))
                    .then((ok) => {
                      if (!ok) setPromote(PROMOTE_IDLE);
                    });
                }}
              >
                Promote
              </Button>
            </div>
          )
        }
      >
        {banner ? (
          <div role="status" className="rounded-md bg-foreground/5 px-3 py-2 text-sm">
            <strong>{banner.title}</strong>
            <p>{banner.text}</p>
            <p className="text-muted-foreground">{banner.howTo}</p>
          </div>
        ) : null}
        {reading.fill !== null ? (
          <div
            role="progressbar"
            aria-label="Pool"
            aria-valuenow={Math.round(reading.fill * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            title={pool ? `Consolidation ${pool.triggerText}` : undefined}
            className="h-1.5 overflow-hidden rounded-full bg-foreground/10"
          >
            <div className="h-full bg-foreground/60" style={{ width: `${reading.fill * 100}%` }} />
          </div>
        ) : null}
        {banner ? null : (
          <p className="text-xs text-muted-foreground" title={pool?.observationsText}>
            {reading.text}
          </p>
        )}
        {pline ? <p className="text-xs text-muted-foreground">{pline}</p> : null}
        {line ? <p className="text-xs text-muted-foreground">{line}</p> : null}
        {note && !note.ok ? (
          <p role="alert" className="text-xs text-red-700 dark:text-red-400">
            {note.text}
          </p>
        ) : null}
        {status.pending ? <p className="text-xs text-amber-700 dark:text-amber-400">{stuckNote(status.pending)}</p> : null}
      </UiSection>
    </div>
  );
}

function Observations({
  feature,
  wolf,
  node,
  setNode,
  status,
}: {
  feature?: string;
  wolf: string;
  node: string | null;
  setNode: (id: string | null) => void;
  status: Status;
}): ReactNode {
  const tree = useMemoryTree(wolf);
  const obs = useMemoryObservations(wolf);
  const { ids: children } = useFeatureChildIds(feature);
  if (node) return <NodeDetail wolf={wolf} id={node} back={() => setNode(null)} />;
  return (
    <QueryView inline load={loadOf(tree)} loadingText="Loading observations…" onRetry={tree.refresh}>
      {(t) => {
        const rows = buildMemoryTreeRows(t);
        const den = denCount(t, status.pool ?? { count: 0 });
        const info: Record<string, GroupInfo> = {};
        for (const r of rows)
          if (r.kind === "feature") {
            info[r.id] = { title: r.title || r.id };
            for (const k of r.tasks) info[k.id] = { title: k.title || k.id, partOf: r.id };
          }
        const blocked = new Map((obs.data ? groupObservations(obs.data.observations) : []).filter((g) => g.blocked).map((g) => [g.key, g]));
        const cause = (id: string): ReactNode => {
          const g = blocked.get(id);
          return g ? <span className="block text-xs text-amber-700 dark:text-amber-400">{blockedLabel(g, info)}</span> : null;
        };
        const mine = (id: string): boolean => observationInThread({ work: id }, feature, children);
        const features = rows.flatMap((r) => {
          if (r.kind !== "feature" || r.itemArchived) return [];
          const tasks = r.tasks.filter((k) => k.pending > 0 && !k.itemArchived);
          const notes = r.own.pending;
          return tasks.length === 0 && notes === 0 ? [] : [{ r, tasks, notes, total: notes + tasks.reduce((n, k) => n + k.pending, 0) }];
        });
        const others = rows.filter((r) => r.kind === "other" && r.pending > 0);
        const showDen = (den ?? 0) > 0;
        const warns = [workApiWarning(obs.data?.blocked), pendingWarning(obs.data?.pending)].filter((w): w is string => !!w);
        return (
          <>
            {warns.map((w) => (
              <p key={w} role="status" className="mx-4 mb-1 rounded-md bg-amber-500/15 px-3 py-1 text-xs text-amber-700 dark:text-amber-400">
                {w}
              </p>
            ))}
            {!showDen && features.length === 0 && others.length === 0 ? (
              <StateBlock kind="empty" text="No pending observations." />
            ) : (
              <List label="Observations">
                {showDen ? (
                  <Row title="Den" detail={cause("den")} status={<Chip>{den}</Chip>}>
                    <IconButton label="Open Den" title="Open Den" onClick={() => setNode("den")}>
                      <ChevronRight className="size-4" />
                    </IconButton>
                  </Row>
                ) : null}
                {features.flatMap(({ r, tasks, notes, total }) => [
                  <Row
                    key={`f:${r.id}`}
                    highlight={mine(r.id)}
                    title={r.title && r.title !== r.id ? r.title : r.id}
                    detail={r.id}
                    status={<Chip>{total}</Chip>}
                  />,
                  ...(notes
                    ? [
                        <Row
                          key={`n:${r.id}`}
                          highlight={mine(r.id)}
                          title={<span className="pl-4">Feature notes</span>}
                          detail={cause(r.id)}
                          status={<Chip>{notes}</Chip>}
                        >
                          <IconButton label="Open feature notes" title="Open feature notes" onClick={() => setNode(r.id)}>
                            <ChevronRight className="size-4" />
                          </IconButton>
                        </Row>,
                      ]
                    : []),
                  ...tasks.map((k) => (
                    <Row
                      key={`t:${k.id}`}
                      highlight={mine(k.id)}
                      title={<span className="pl-4">{k.title && k.title !== k.id ? k.title : k.id}</span>}
                      detail={
                        <span className="pl-4">
                          {k.id}
                          {cause(k.id)}
                        </span>
                      }
                      status={<Chip>{k.pending}</Chip>}
                    >
                      <IconButton label={`Open ${k.title || k.id}`} title={`Open ${k.title || k.id}`} onClick={() => setNode(k.id)}>
                        <ChevronRight className="size-4" />
                      </IconButton>
                    </Row>
                  )),
                ])}
                {others.map((r) => (
                  <Row key={`o:${r.id}`} title={r.id} detail={cause(r.id)} status={<Chip>{r.pending}</Chip>}>
                    <IconButton label={`Open ${r.id}`} title={`Open ${r.id}`} onClick={() => setNode(r.id)}>
                      <ChevronRight className="size-4" />
                    </IconButton>
                  </Row>
                ))}
              </List>
            )}
          </>
        );
      }}
    </QueryView>
  );
}

function NodeDetail({ wolf, id, back }: { wolf: string; id: string; back: () => void }): ReactNode {
  const obs = useMemoryNode(wolf, id);
  return (
    <div className="flex flex-col gap-2 px-4">
      <button type="button" className="inline-flex min-h-11 items-center gap-1 self-start text-sm" onClick={back}>
        <ChevronRight className="size-4 rotate-180" aria-hidden />
        Back to observations
      </button>
      <h3 className="text-sm font-medium">{id === "den" ? "Den" : id}</h3>
      <QueryView inline load={loadOf(obs)} loadingText="Loading…" onRetry={obs.refresh}>
        {(o) =>
          o.pending.length === 0 ? (
            <StateBlock kind="empty" text="Nothing pending." />
          ) : (
            <ul className="flex flex-col gap-2">
              {o.pending.map((p) => (
                <li key={p.id} className="text-sm">
                  <span className="text-xs text-muted-foreground">{p.recordedAt ?? ""}</span>
                  <div className="whitespace-pre-wrap">{p.content}</div>
                </li>
              ))}
            </ul>
          )
        }
      </QueryView>
    </div>
  );
}

function TopicsSection({ wolf }: { wolf: string }): ReactNode {
  const topics = useMemoryTopics(wolf);
  const keep = useKeepLocal();
  return (
    <QueryView inline load={loadOf(topics)} loadingText="Loading topics…" onRetry={topics.refresh}>
      {(m) => (
        <>
          <p className="px-4 pb-1 text-xs text-muted-foreground">{topicsHeader(m)}</p>
          {m.topics.length === 0 ? (
            <StateBlock kind="empty" text="No session topics." />
          ) : (
            <List label="Session topics">
              {sortedTopics(m.topics).map((t) => {
                const chip = topicChip(t);
                const src = sourceLabels(t.sources);
                return (
                  <Row
                    key={t.id}
                    title={<a href={hashRoute("/memory/topic", { wolf, id: t.id })}>{t.title}</a>}
                    detail={[formatTopicSize(t.bytes), ...src].join(" · ")}
                    status={
                      chip ? (
                        <span title={chip.title}>
                          <Chip tone={chip.tone === "warn" ? "warn" : chip.tone === "good" ? "ok" : "idle"}>{chip.label}</Chip>
                        </span>
                      ) : null
                    }
                  >
                    <label className="flex min-h-11 items-center gap-2 text-xs">
                      <input type="checkbox" checked={t.keepLocal} onChange={(e) => void keep.run({ wolf, id: t.id, keepLocal: e.target.checked })} />
                      Keep local
                    </label>
                  </Row>
                );
              })}
            </List>
          )}
        </>
      )}
    </QueryView>
  );
}
