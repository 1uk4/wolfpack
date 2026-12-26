"use client";

/**
 * The Activity page's list (work-wolfpack-vIPcNeB, ported). Presentational: ActivityPage owns the URL and the fetching. Rows are two compact lines: the type icon, then wolf over target, with domain over time on the right
 * on a phone; every control is a 44px target. A row's target links to its graph node where the map has one.
 */
import { useContext, useEffect, useRef, useState } from "react";
import { Bot } from "lucide-react";
import { useSubagentModal } from "../../../shared/app/subagent-opener";
import type { MergedRow } from "../model/merge-runs";
import { mergeRuns } from "../model/merge-runs";
import { describeEvent, iconForEvent, labelForEvent } from "../model/type-icons";
import { hideHeartbeats } from "../model/hide-heartbeats";
import { OrchestratorMark } from "../../../shared/shell/sidebar-parts";
import type { HistoryRow } from "../model/history-state";
import { graphNodeIdForTarget } from "../model/history-query";
import { relativeTime } from "../../../shared/activity-feed/feed";
import { setKbHover } from "../../../shared/kb-hover";
import { useHasPaneHeader } from "../../../shared/panes/pane-header";
import { EmptyState, ErrorState, LoadingState } from "../../../shared/ui/states";
import { useWorkTitle } from "../../../shared/ui/work-id-chip";
import { outcomeFor, outcomeOf, outcomeText, promoteLine, WAITING_TEXT, type Outcome } from "../model/memory-outcome";
import { DecisionsContext, EntryLookupContext, useEntryTitle } from "./entry-title";
import { Badge } from "../../../shared/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../shared/ui/tooltip";

export interface ActivityHistoryViewProps {
  status: "loading" | "ready" | "error";
  rows: readonly HistoryRow[];
  nextCursor?: string;
  /** Rows are filtered client side (a feature in scope): a page can come up empty while more exist. */
  scoped?: boolean;
  /** The feature's child list hit its page cap: the filter may miss rows. */
  childrenTruncated?: boolean;
  message?: string;
  /** A pack started by `wolfpack up`: no hub keeps a history, so the page says so instead of loading. */
  local?: boolean;
  onMore: (cursor: string) => void;
  onRetry: () => void;
  loadingMore?: boolean;
  /** The last Load more failed: shown under the rows with its own Retry on the same cursor. */
  moreError?: string;
  /** The graph's `links.focus`, passed in by the page (a system may not import another). */
  graphHref: (nodeId: string) => string;
  /** Docked beside the graph: a node link focuses it there instead of navigating. */
  onFocusNode?: (nodeId: string) => void;
  /** A work-item target opens that item's work page (the page passes Work's opener; a system may not import another). */
  onOpenWork?: (workId: string) => void;
  workHref?: (workId: string) => string;
  /** In a docked side panel or sheet: the rows run edge to edge through the host's padding. */
  docked?: boolean;
  /** The wolf mark colour (hex) for a wolf name; the page reads it from presence. */
  wolfHex?: (wolf: string) => string | undefined;
}

/** The nearest ancestor that scrolls (the panel or page body); null falls back to the viewport. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  try {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const y = getComputedStyle(p).overflowY;
      if (y === "auto" || y === "scroll") return p;
    }
  } catch {
    /* no layout engine */
  }
  return null;
}

/** "just now", "12m ago", "3h ago", then the date once a day old. The full time stays in the title. */
function agoLabel(ts: number, now = Date.now()): string {
  if (now - ts >= 86_400_000) return new Date(ts).toLocaleDateString();
  const r = relativeTime(now, ts);
  return r === "now" ? "just now" : `${r} ago`;
}

function actorLabel(a: HistoryRow["actor"]): string {
  if (!a) return "";
  return a.wolf ?? a.subagent ?? a.title ?? a.kind;
}

/** "merged into <entry> · Section": the entry is a link to the KB entry when the page gave a lookup, else its title or id. */
function OutcomeText({ o }: { o: Outcome }) {
  const lookup = useContext(EntryLookupContext);
  const title = useEntryTitle(o.entryId && !o.entryTitle ? o.entryId : undefined);
  const entry = o.entryId ? (o.entryTitle ?? title ?? o.entryId) : undefined;
  return (
    <span title={o.reason}>
      {o.lead}
      {o.parts?.map((p, i) => (
        <span key={i}>
          {i ? " · " : " "}
          <OutcomeText o={p} />
        </span>
      ))}
      {entry && (
        <>
          {" "}
          {lookup && o.entryId ? (
            <a href={lookup.href(o.entryId)} data-testid="activity-open-entry" className="underline underline-offset-2">
              {entry}
            </a>
          ) : (
            entry
          )}
        </>
      )}
      {o.section ? ` · ${o.section}` : ""}
    </span>
  );
}

function Row({
  all,
  row,
  graphHref,
  onFocusNode,
  onOpenWork,
  workHref,
  wolfHex,
}: {
  all: readonly HistoryRow[];
  row: MergedRow;
  graphHref: (nodeId: string) => string;
  onFocusNode?: (nodeId: string) => void;
  onOpenWork?: (id: string) => void;
  workHref?: (id: string) => string;
  wolfHex?: (wolf: string) => string | undefined;
}) {
  const Icon = iconForEvent(row);
  const tip = describeEvent(row) ? `${labelForEvent(row)}: ${describeEvent(row)}` : labelForEvent(row);
  const work = row.target?.kind === "work-item" ? row.target.id : null;
  // A subagent row's name opens the subagent panel, the same modal the sidebar's SubagentRow opens (shared/app/subagent-opener).
  const opener = useSubagentModal();
  const childId = row.verb.startsWith("subagent-") ? row.actor?.threadId : undefined;
  const node = row.target ? graphNodeIdForTarget(row.target) : null;
  // A subagent row names the subagent; its target is only the parent thread.
  const sub = row.verb.startsWith("subagent-") ? row.actor?.subagent : undefined;
  // A work target the hub sent without a title is resolved through the chip lookup (cached per id); the id shows until then.
  const workTitle = useWorkTitle(work ?? undefined, row.target?.title);
  const isPromote = row.verb === "memory-promote";
  const isDone = row.verb === "curate-done";
  const promoteWorkTitle = useWorkTitle(isPromote ? row.data?.workItem : undefined);
  const promoted = isPromote ? promoteLine(row, promoteWorkTitle) : undefined;
  const decisions = useContext(DecisionsContext);
  // Work records go straight to the work item's Record, never through the curator: no outcome and no waiting text.
  const isWork = isPromote && row.data?.kind === "work";
  const outcome = isWork ? undefined : isPromote ? outcomeFor(row, all, decisions) : isDone ? outcomeOf(row) : undefined;
  const doneTitle = useEntryTitle(isDone ? outcome?.entryId : undefined);
  const memoryLabel = promoted
    ? isWork
      ? promoted.title
      : outcome
        ? `${promoted.title} · ${outcomeText(outcome, undefined)}${outcome.reason ? ` (${outcome.reason})` : ""}`
        : `${promoted.title} · ${WAITING_TEXT}`
    : outcome
      ? outcomeText(outcome, doneTitle)
      : undefined;
  const label = sub ?? (row.target ? (workTitle ?? row.target.id) : "");
  // The graph rings the wolf and target this row names while it is hovered or focused.
  const enter = () => setKbHover({ wolf: row.actor?.wolf, target: row.target ? { kind: row.target.kind, id: row.target.id } : undefined });
  const leave = () => setKbHover(null);
  // Controlled so a tap opens it too: phones have no hover, and Radix tooltips open on hover and focus only.
  const [tipOpen, setTipOpen] = useState(false);
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- hover/focus only toggles the row's hover state; the row has no action of its own
    <li
      data-testid="activity-row"
      onMouseEnter={enter}
      onMouseLeave={leave}
      onFocus={enter}
      onBlur={leave}
      className="flex items-center gap-3 border-b border-border px-4 py-2 text-sm"
    >
      <TooltipProvider>
        <Tooltip open={tipOpen} onOpenChange={setTipOpen}>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={tip}
              onClick={() => setTipOpen((o) => !o)}
              className="hit-area-row inline-flex shrink-0 items-center justify-center text-muted-foreground"
            >
              <Icon className="size-5" aria-hidden />
            </button>
          </TooltipTrigger>
          <TooltipContent>{describeEvent(row) || labelForEvent(row)}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div data-testid="activity-row-top" className="flex min-w-0 items-center gap-2">
          {actorLabel(row.actor) && (
            <span className="flex min-w-0 items-center gap-1 truncate font-medium">
              {row.actor?.wolf && <OrchestratorMark hex={wolfHex?.(row.actor.wolf)} />}
              {actorLabel(row.actor)}
            </span>
          )}
          {row.count > 1 && <span className="shrink-0 text-xs text-muted-foreground">×{row.count}</span>}
          {(row.workspace ?? row.domain) && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{row.workspace ?? row.domain}</span>}
        </div>
        <div data-testid="activity-row-bottom" className="flex min-w-0 items-center gap-2">
          {childId && <Bot className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
          {childId ? (
            <a
              href={`#/thread?id=${encodeURIComponent(childId)}`}
              data-testid="activity-open-subagent"
              title={label}
              onClick={(e) => {
                e.preventDefault();
                opener.openSubagent({ id: childId, title: label, kind: "subagent", parentThreadId: row.actor?.parentThreadId ?? "" } as unknown as Parameters<
                  typeof opener.openSubagent
                >[0]);
              }}
              className="hit-area-row min-w-0 truncate underline underline-offset-2"
            >
              {label}
            </a>
          ) : memoryLabel !== undefined ? (
            <span data-testid="activity-memory-target" title={memoryLabel} className="min-w-0 flex-1 truncate">
              {promoted && (
                <>
                  {promoted.text}
                  {isWork ? "" : " · "}
                </>
              )}
              {isWork ? null : outcome ? <OutcomeText o={outcome} /> : WAITING_TEXT}
            </span>
          ) : (
            row.target &&
            (work && onOpenWork ? (
              <a
                href={workHref?.(work) ?? "#"}
                data-testid="activity-open-work"
                title={label}
                onClick={(e) => {
                  e.preventDefault();
                  onOpenWork(work);
                }}
                className="hit-area-row min-w-0 flex-1 truncate underline underline-offset-2"
              >
                {label}
              </a>
            ) : node ? (
              <a
                href={graphHref(node)}
                title={label}
                onClick={
                  onFocusNode
                    ? (e) => {
                        e.preventDefault();
                        onFocusNode(node);
                      }
                    : undefined
                }
                className="hit-area-row min-w-0 flex-1 truncate underline underline-offset-2"
              >
                {label}
              </a>
            ) : (
              <span title={label} className="min-w-0 flex-1 truncate">
                {label}
              </span>
            ))
          )}
          {row.verb === "subagent-resumed" && (
            <span data-testid="activity-resumed-badge" className="shrink-0">
              <Badge>resumed</Badge>
            </span>
          )}
          <time dateTime={new Date(row.ts).toISOString()} title={new Date(row.ts).toLocaleString()} className="ml-auto shrink-0 text-xs text-muted-foreground">
            {agoLabel(row.ts)}
          </time>
        </div>
      </div>
    </li>
  );
}

export function ActivityHistoryView({
  status,
  rows,
  nextCursor,
  scoped,
  childrenTruncated,
  message,
  local,
  onMore,
  onRetry,
  loadingMore,
  moreError,
  graphHref,
  onFocusNode,
  onOpenWork,
  workHref,
  docked,
  wolfHex,
}: ActivityHistoryViewProps) {
  // In a pane the title lives in the pane header; outside one the view draws it.
  const inPane = useHasPaneHeader();
  const sentinel = useRef<HTMLDivElement>(null);
  const showMore = (rows.length > 0 || (scoped && !!nextCursor)) && !!nextCursor && !moreError;
  // Infinite scroll: the sentinel under the list loads the next page when it comes into view. The observer is made again after each load, so a sentinel
  // that is still in view asks for the next page (its first callback reports the current state).
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !showMore || loadingMore || !nextCursor || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onMore(nextCursor);
      },
      { root: scrollParent(el) },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [showMore, loadingMore, nextCursor, rows.length, onMore]);
  return (
    <div
      className={`flex flex-col gap-3 [&>*:not(ul)]:mx-4 ${docked || onFocusNode ? "-mx-4 w-[calc(100%+2rem)] pb-4" : "w-full py-4"}`}
      data-testid="activity-history"
    >
      {inPane || docked || onFocusNode ? null : <h1 className="text-base font-semibold max-md:pl-12">Activity</h1>}
      {local && <EmptyState title="No activity here yet." hint="Activity appears when this computer joins a hub." />}
      {!local && status === "loading" && <LoadingState label="Loading activity…" />}
      {!local && status === "error" && <ErrorState message={message ?? "Could not load activity."} onRetry={onRetry} />}
      {!local && status === "ready" && childrenTruncated && (
        <p className="text-xs text-muted-foreground">Showing activity for the first part of this feature's items only.</p>
      )}
      {!local && status === "ready" && rows.length === 0 && scoped && nextCursor && (
        <p className="text-sm text-muted-foreground" data-testid="activity-none-on-page">
          No matching activity on this page
        </p>
      )}
      {!local && status === "ready" && rows.length === 0 && !(scoped && nextCursor) && <EmptyState title="No activity yet." />}
      {rows.length > 0 && (
        <ul className="flex flex-col" data-testid="activity-list">
          {mergeRuns(hideHeartbeats(rows)).map((r) => (
            <Row
              all={rows}
              key={`${r.source}:${r.id}`}
              row={r}
              graphHref={graphHref}
              onFocusNode={onFocusNode}
              onOpenWork={onOpenWork}
              workHref={workHref}
              wolfHex={wolfHex}
            />
          ))}
        </ul>
      )}
      {(rows.length > 0 || (scoped && nextCursor)) && nextCursor && moreError && !loadingMore && (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="activity-more-error">
          <span className="text-destructive">Could not load more</span>
          <button
            type="button"
            data-testid="activity-more-retry"
            onClick={() => onMore(nextCursor)}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border px-3 hover:bg-accent"
          >
            Retry
          </button>
        </div>
      )}
      {showMore && (
        <div ref={sentinel} data-testid="activity-sentinel" className="min-h-4 text-center text-xs text-muted-foreground">
          {loadingMore ? "Loading…" : null}
        </div>
      )}
    </div>
  );
}
