"use client";
import { useId, type ReactNode } from "react";
import type { SubagentSummary, ThreadContext } from "@wolfpack/protocol";
import { Popover, PopoverAnchor, PopoverContent } from "../../../../shared/ui/popover";
import { formatTokens } from "../../../../shared/ui/format-tokens";
import { useThreadCost, useThreadCostSplit } from "../../hooks";
import type { FeatureModel } from "../../model/feature-progress";
import { costFigure, money, ringOf, todayFigure, type Figure, type Ring } from "../../model/header/thread-stats";
import { costLabel } from "../../model/thread-meta";
import type { FreshStartButton } from "../fresh-start";
import { ThreadDetails } from "./thread-details";
import { useCompaction, useDetailsOpen } from "./use-thread-details";

function Cell({ id, label, title, children }: { id: string; label: string; title?: string | undefined; children: ReactNode }): ReactNode {
  return (
    <span data-cell={id} title={title} className={`th-cell th-cell-${id}`}>
      <span className="hud-lab th-lab">{label}</span>
      {children}
    </span>
  );
}

const Money = ({ f }: { f: Figure }): ReactNode => (
  <span className="th-val">
    {f.text}
    {f.est && <small className="th-small"> est.</small>}
    {f.more && <small className="th-small"> + {f.more}</small>}
  </span>
);

function ContextCell({ ring }: { ring: Ring | null }): ReactNode {
  const at = ring?.mark;
  return (
    <span data-cell="context" className="th-cell th-cell-context">
      {ring?.percent != null && (
        <svg className={`th-ring${ring.amber ? " th-amber" : ""}`} viewBox="0 0 34 34" aria-hidden="true">
          <circle className="th-rail" cx="17" cy="17" r="14" />
          <circle className="th-arc" cx="17" cy="17" r="14" pathLength="100" strokeDasharray={`${ring.percent} 100`} transform="rotate(-90 17 17)" />
          {at != null && <path className="th-mark" data-testid="context-mark" d="M17 0.5V6" transform={`rotate(${at * 3.6} 17 17)`} />}
        </svg>
      )}
      <span className="flex min-w-0 flex-col">
        <span className="hud-lab th-lab">Context</span>
        <span className="th-val">
          {ring?.percent != null && <span className={ring.amber ? "th-warn" : undefined}>{ring.percent}% </span>}
          <small className="th-small th-ctx-sub">{ring?.label ?? "—"}</small>
        </span>
      </span>
    </span>
  );
}

/** The figures. The whole group is one button that opens the details: put no control inside it. */
export function ThreadStats({
  threadId,
  wolf,
  kind,
  context,
  tasks,
  helpers,
  turnRunning = false,
  onCompact,
  mergeTarget,
  fresh,
}: {
  threadId: string;
  wolf: string;
  kind: "home" | "feature" | "helper";
  context: ThreadContext | null;
  tasks: FeatureModel | null;
  helpers: readonly SubagentSummary[];
  turnRunning?: boolean;
  onCompact?: (() => Promise<unknown>) | undefined;
  mergeTarget?: string | undefined;
  fresh?: FreshStartButton | undefined;
}): ReactNode {
  const helper = kind === "helper";
  const costQ = useThreadCost(threadId);
  const splitQ = useThreadCostSplit(threadId);
  const cost = costQ.data ?? null;
  const split = splitQ.data ?? null;
  const pending = splitQ.isLoading || (!split && costQ.isLoading);
  const sums = helper ? split?.own : split?.total;
  const figure = pending ? { text: "…", est: false } : sums ? money(sums) : costFigure(null, cost);
  const out = sums ? sums.output : cost?.output;
  const missing = !helper && !split && splitQ.error ? "Helpers are missing from this figure: the cost split could not be read." : undefined;
  const compaction = useCompaction(onCompact, context);
  const details = useDetailsOpen(compaction.running);
  const panelId = useId();
  const cells = (
    <>
      <Cell id="cost" label="Cost" title={missing ?? (!split && cost ? costLabel(cost) : undefined)}>
        <span data-testid="thread-cost" className="flex min-w-0">
          <Money f={figure} />
        </span>
      </Cell>
      {kind === "home" && split && (
        <Cell id="today" label="Today">
          <Money f={todayFigure(split)} />
        </Cell>
      )}
      {kind === "feature" && tasks && (
        <Cell id="tasks" label="Tasks">
          <span className="th-val flex items-center gap-2">
            <span>
              {tasks.shipped} <small className="th-small">/ {tasks.total}</small>
            </span>
            <span className={`th-seg${tasks.total > 8 ? " th-seg-long" : ""}`} aria-hidden="true">
              {tasks.graph.nodes.map((n) => (
                <i key={n.id} data-status={n.status} />
              ))}
            </span>
          </span>
        </Cell>
      )}
      <Cell id="tokens" label="Tokens out">
        <span className="th-val">{pending ? "…" : out === undefined ? "—" : formatTokens(out)}</span>
      </Cell>
      {!helper && (
        <Cell id="helpers" label="Helpers">
          <span className="th-val">
            <span className={helpers.length > 0 ? "th-sub" : undefined}>{helpers.length}</span>{" "}
            <small className="th-small">
              <span className="th-word">active</span>
              {split ? ` / ${split.helperCount}` : ""}
            </small>
          </span>
        </Cell>
      )}
      <ContextCell ring={ringOf(context)} />
    </>
  );
  const look = `th-stats th-stats-${kind} hud-corners`;
  return (
    <Popover open={details.open} onOpenChange={(next) => !next && details.close()}>
      <PopoverAnchor asChild>
        <button
          type="button"
          data-testid="thread-stats"
          className={`${look} th-open`}
          aria-haspopup="dialog"
          aria-expanded={details.open}
          aria-controls={panelId}
          {...details.button}
        >
          {cells}
          <span className="sr-only">Show the cost and context details</span>
        </button>
      </PopoverAnchor>
      <PopoverContent id={panelId} aria-label="Cost and context details" align="center" className="th-details hud-corners" {...details.panel}>
        <ThreadDetails
          threadId={threadId}
          wolf={wolf}
          kind={kind}
          context={context}
          tasks={tasks}
          helpers={helpers}
          mergeTarget={mergeTarget}
          splitQ={splitQ}
          costQ={costQ}
          compaction={{ ...compaction, turnRunning, available: onCompact !== undefined, fresh }}
        />
      </PopoverContent>
    </Popover>
  );
}
