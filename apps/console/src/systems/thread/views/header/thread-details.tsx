"use client";
// The details behind the thread header's figures: context and compaction, the cost and its split, helpers and the branch.
import { useEffect, useState, type ReactNode } from "react";
import type { CostSums, SubagentSummary, ThreadContext, ThreadCost, ThreadCostSplit } from "@wolfpack/protocol";
import type { QueryShape } from "../../../../shared/query/hooks";
import { formatTokens } from "../../../../shared/ui/format-tokens";
import { useThreadGit } from "../../hooks";
import { childTimes } from "../../model/children";
import type { FeatureModel } from "../../model/feature-progress";
import { contextView } from "../../model/thread-context";
import {
  addSums,
  agentLabel,
  barKind,
  costliest,
  dayRows,
  moneyLines,
  shortDate,
  taskRows,
  tokensIn,
  type BillingKind,
} from "../../model/header/thread-details";
import { costFigure } from "../../model/header/thread-stats";
import { CompactionSize } from "../compaction-size";
import type { FreshStartButton } from "../fresh-start";

const action = "inline-flex min-h-11 items-center rounded-md px-2 text-xs hover:bg-muted disabled:opacity-50";

export interface DetailsCompaction {
  run: () => Promise<void>;
  running: boolean;
  failure: string | null;
  turnRunning: boolean;
  available: boolean;
  fresh?: FreshStartButton | undefined;
}

const Section = ({ label, children }: { label: string; children: ReactNode }): ReactNode => (
  <section aria-label={label} className="th-sec">
    <h3 className="hud-lab">{label}</h3>
    {children}
  </section>
);

const Note = ({ children }: { children: ReactNode }): ReactNode => <p className="text-xs text-muted-foreground">{children}</p>;

const Money = ({ sums }: { sums: CostSums }): ReactNode => (
  <>
    {moneyLines(sums).map((line) => (
      <span key={line} className="th-money">
        {line}
      </span>
    ))}
  </>
);

const Pairs = ({ rows }: { rows: readonly [string, ReactNode, string?][] }): ReactNode => (
  <ul className="th-list">
    {rows.map(([name, value, key]) => (
      <li key={key ?? name}>
        {typeof value === "string" ? (
          <>
            <span className="shrink-0">{name}</span>
            <span className="min-w-0 text-right wrap-anywhere">{value}</span>
          </>
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate" title={name}>
              {name}
            </span>
            <span className="th-amounts">{value}</span>
          </>
        )}
      </li>
    ))}
  </ul>
);

function Failed({ what, retry }: { what: string; retry: () => Promise<void> }): ReactNode {
  return (
    <p role="alert" className="flex items-center gap-2 text-xs text-destructive">
      {what}
      <button type="button" onClick={() => void retry()} className={action}>
        Retry
      </button>
    </p>
  );
}

function ContextSection({ wolf, context, compaction }: { wolf: string; context: ThreadContext | null; compaction: DetailsCompaction }): ReactNode {
  if (!context) {
    return (
      <Section label="Context">
        <Note>Context unknown.</Note>
      </Section>
    );
  }
  const view = contextView(context);
  const amber = view.warn;
  const { fresh } = compaction;
  return (
    <Section label="Context">
      <div
        aria-label="Context used"
        aria-valuemin={0}
        aria-valuemax={100}
        {...(view.percent !== null ? { role: "meter", "aria-valuenow": view.percent } : {})}
        className={`th-meter${amber ? " th-amber" : ""}`}
      >
        <i style={{ width: `${Math.min(view.percent ?? 0, 100)}%` }} />
        {context.window && context.startAt !== undefined && (
          <u aria-hidden="true" data-testid="compaction-mark" style={{ left: `${Math.min((context.startAt / context.window) * 100, 100)}%` }} />
        )}
      </div>
      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-xs">
            {view.label}
            {context.window ? ` of ${formatTokens(context.window)}` : ""}
          </span>
          <CompactionSize wolf={wolf} context={context} />
        </div>
        {compaction.available && (
          <button
            type="button"
            aria-label="Compact the context"
            disabled={compaction.turnRunning || compaction.running}
            onClick={() => void compaction.run()}
            className={`${action} th-go`}
          >
            {compaction.running ? "Compacting…" : "Compact now"}
          </button>
        )}
        {fresh && (
          <button type="button" disabled={fresh.asking || fresh.why !== null} onClick={() => void fresh.run()} className={`${action} th-go`}>
            {fresh.asking ? "Asking…" : "Fresh start"}
          </button>
        )}
      </div>
      {compaction.available && compaction.turnRunning && !compaction.running && <Note>You can compact when {wolf} has finished this turn.</Note>}
      {fresh?.why && <Note>{fresh.why}</Note>}
      {compaction.failure && (
        <p role="alert" className="text-xs text-destructive">
          {compaction.failure}
        </p>
      )}
    </Section>
  );
}

function Total({ split, own }: { split: ThreadCostSplit; own: string }): ReactNode {
  const figure = costFigure(split, null);
  const helpers = addSums(split.byAgent.map((a) => a.sums));
  const kind = barKind(split.total);
  return (
    <section aria-label="Cost" className="th-sec">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="hud-lab">Cost of this thread</h3>
          <div className="th-big">
            {figure.more ? (
              <span className="th-lines">
                <Money sums={split.total} />
              </span>
            ) : (
              <>
                {figure.text}
                {figure.est && <small className="th-small"> est.</small>}
              </>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          <div>
            <span className="hud-lab block">
              <i className="th-key" /> {own}
            </span>
            <Money sums={split.own} />
          </div>
          <div>
            <span className="hud-lab block">
              <i className="th-key th-key-sub" /> Helpers
            </span>
            <Money sums={helpers} />
          </div>
        </div>
      </div>
      {kind && (
        <div className="th-split" aria-hidden="true">
          <i style={{ flexGrow: split.own[kind] }} />
          <i className="th-key-sub" style={{ flexGrow: helpers[kind] }} />
        </div>
      )}
    </section>
  );
}

function AgentRow({ name, count, sums, className }: { name: ReactNode; count?: number; sums: CostSums; className?: string }): ReactNode {
  return (
    <tr className={className}>
      <th scope="row" title={typeof name === "string" ? name : undefined}>
        {name}
      </th>
      <td>{count}</td>
      <td>{formatTokens(tokensIn(sums))}</td>
      <td>{formatTokens(sums.output)}</td>
      <td>
        <Money sums={sums} />
      </td>
    </tr>
  );
}

function Agents({ split, own }: { split: ThreadCostSplit; own: string }): ReactNode {
  return (
    <table aria-label="Cost by helper type" className="th-table">
      <thead>
        <tr>
          <th scope="col">
            <span className="sr-only">Who</span>
          </th>
          <th scope="col">Count</th>
          <th scope="col">In</th>
          <th scope="col">Out</th>
          <th scope="col">Cost</th>
        </tr>
      </thead>
      <tbody>
        <AgentRow name={own} sums={split.own} />
        <AgentRow name="Helpers" count={split.helperCount} sums={addSums(split.byAgent.map((a) => a.sums))} />
        {split.byAgent.map((a) => (
          <AgentRow key={a.agent} className="th-sub-row" name={agentLabel(a.agent)} count={a.count} sums={a.sums} />
        ))}
        <AgentRow className="th-sum" name="Total" count={split.helperCount} sums={split.total} />
      </tbody>
    </table>
  );
}

const wholeDollars = (n: number): string => (n < 1 ? "<$1" : `$${Math.round(n).toLocaleString("en-US")}`);

function Days({ split }: { split: ThreadCostSplit }): ReactNode {
  const days = dayRows(split);
  const kind = barKind(split.total);
  const max = kind ? Math.max(...days.map((d) => d.sums[kind]), 0) : 0;
  return (
    <Section label="Cost per day">
      {kind && max > 0 ? (
        <ul className="th-days">
          {days.map((d) => (
            <li key={d.day} title={`${shortDate(d.day)}: ${moneyLines(d.sums).join(", ")}`}>
              {d.sums[kind] > 0 && (
                <span aria-hidden="true" className="th-amount" data-len={wholeDollars(d.sums[kind]).length}>
                  {wholeDollars(d.sums[kind])}
                </span>
              )}
              <i aria-hidden="true" style={{ height: `${(d.sums[kind] / max) * 56}px` }} />
              <span>{d.label}</span>
              <span className="sr-only">: {moneyLines(d.sums).join(", ")}</span>
            </li>
          ))}
        </ul>
      ) : (
        <Pairs rows={days.map((d) => [d.label, <Money key="m" sums={d.sums} />, d.day])} />
      )}
      {split.featureThreads && <Note>Feature threads: {moneyLines(split.featureThreads).join(" · ")}, not part of the total</Note>}
    </Section>
  );
}

const TASKS_SHOWN = 8;

const More = ({ names }: { names: readonly string[] }): ReactNode => <li title={names.join(", ")}>+{names.length} more</li>;

function Tasks({ split, tasks }: { split: ThreadCostSplit; tasks: FeatureModel | null }): ReactNode {
  const rows = taskRows(split, tasks);
  const kind: BillingKind | null = barKind(split.total);
  const max = kind ? Math.max(...rows.map((r) => r.sums[kind]), 0) : 0;
  const { shown, hidden } = costliest(rows, kind, TASKS_SHOWN);
  return (
    <Section label="Cost per task">
      <ul className="th-tasks">
        {shown.map((r) => (
          <li key={r.id}>
            <p>
              <span className="min-w-0 flex-1 truncate" title={r.label}>
                {r.label}
              </span>{" "}
              <span className="th-amounts">
                <Money sums={r.sums} />
              </span>
            </p>
            {kind && max > 0 && <i aria-hidden="true" style={{ width: `${(r.sums[kind] / max) * 100}%` }} />}
          </li>
        ))}
        {hidden.length > 0 && <More names={hidden.map((r) => r.label)} />}
      </ul>
    </Section>
  );
}

function Branch({ threadId, mergeTarget }: { threadId: string; mergeTarget: string | undefined }): ReactNode {
  const q = useThreadGit(threadId);
  const g = q.data;
  let body: ReactNode;
  if (g && "branch" in g) {
    const into = mergeTarget ?? g.base;
    body = (
      <Pairs
        rows={[
          ["Branch", g.branch],
          ["Changes", g.changed > 0 ? `${g.changed} ${g.changed === 1 ? "file" : "files"} not committed` : "Nothing uncommitted"],
          ["Commits", `${g.ahead} ahead${g.behind > 0 ? `, ${g.behind} behind` : ""}`],
          ...(into ? [["Merges into", into] as [string, string]] : []),
        ]}
      />
    );
  } else if (g) body = <Note>This thread has no branch.</Note>;
  else body = q.error ? <Failed what="Could not load the branch." retry={q.refresh} /> : <Note>Loading…</Note>;
  return <Section label="Branch">{body}</Section>;
}

const RUNNING_SHOWN = 3;

function Helpers({ running, split }: { running: readonly SubagentSummary[]; split: ThreadCostSplit | null }): ReactNode {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(t);
  }, []);
  const [opened, setOpened] = useState<string | null>(null);
  const top = split?.topHelpers ?? [];
  const nameOf = (h: SubagentSummary): string => h.title || (h.agent ?? h.id);
  if (running.length === 0 && top.length === 0) return null;
  return (
    <>
      {running.length > 0 && (
        <Section label="Active now">
          <ul className="th-list">
            {running.slice(0, RUNNING_SHOWN).map((h) => {
              const open = opened === h.id;
              const cut = open ? "wrap-anywhere" : "truncate";
              return (
                <li key={h.id}>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpened(open ? null : h.id)}
                    className="flex w-full items-center gap-2.5 rounded-md text-left hover:bg-muted pointer-coarse:min-h-11"
                  >
                    <span className={`max-w-3/5 min-w-0 shrink-0 ${cut}`} title={nameOf(h)}>
                      {nameOf(h)}
                    </span>
                    <span className={`min-w-0 flex-1 text-muted-foreground ${cut}`} title={h.step}>
                      {h.step}
                    </span>
                    <span className="shrink-0">{childTimes(h, now)?.total}</span>
                  </button>
                </li>
              );
            })}
            {running.length > RUNNING_SHOWN && <More names={running.slice(RUNNING_SHOWN).map(nameOf)} />}
          </ul>
        </Section>
      )}
      {top.length > 0 && (
        <Section label="Most expensive">
          <Pairs rows={top.map((h) => [h.name ?? agentLabel(h.agent), <Money key="m" sums={h.sums} />, h.id])} />
        </Section>
      )}
    </>
  );
}

function Plain({ wolf, costQ, own }: { wolf: string; costQ: QueryShape<ThreadCost | null>; own?: CostSums | undefined }): ReactNode {
  const cost = own ?? costQ.data;
  if (!cost) {
    if (costQ.error) return <Failed what="Could not load the cost." retry={costQ.refresh} />;
    return <Note>{costQ.isLoading ? "Loading…" : "No cost is recorded for this thread."}</Note>;
  }
  return (
    <section aria-label="Tokens" className="th-sec">
      <Pairs
        rows={[
          ["Tokens in", formatTokens(tokensIn(cost))],
          ["Tokens out", formatTokens(cost.output)],
          ["Calls", String(cost.calls)],
        ]}
      />
      {!own && costQ.data && <Note>The split needs a newer version of {wolf}.</Note>}
    </section>
  );
}

export function ThreadDetails({
  threadId,
  wolf,
  kind,
  context,
  tasks,
  helpers,
  mergeTarget,
  splitQ,
  costQ,
  compaction,
}: {
  threadId: string;
  wolf: string;
  kind: "home" | "feature" | "helper";
  context: ThreadContext | null;
  tasks: FeatureModel | null;
  helpers: readonly SubagentSummary[];
  mergeTarget: string | undefined;
  splitQ: QueryShape<ThreadCostSplit | null>;
  costQ: QueryShape<ThreadCost | null>;
  compaction: DetailsCompaction;
}): ReactNode {
  const split = splitQ.data ?? null;
  const own = kind === "home" ? "Home thread" : "This thread";
  const unpriced = split?.total.unpriced ?? 0;
  if (kind === "helper") {
    return (
      <div className="th-body">
        <ContextSection wolf={wolf} context={context} compaction={compaction} />
        {!split && splitQ.error ? (
          <Failed what="Could not load the cost." retry={splitQ.refresh} />
        ) : !split && splitQ.isLoading ? (
          <Note>Loading…</Note>
        ) : (
          <Plain wolf={wolf} costQ={costQ} own={split?.own} />
        )}
      </div>
    );
  }
  const counted = split && split.total.calls > 0 ? split : null;
  return (
    <div className="th-body">
      <div className="th-two">
        <div className="th-col">
          <ContextSection wolf={wolf} context={context} compaction={compaction} />
          {split ? (
            counted ? (
              <Total split={counted} own={own} />
            ) : (
              <Note>No model calls counted yet.</Note>
            )
          ) : splitQ.error ? (
            <Failed what="Could not load the cost split: helpers are missing from the cost." retry={splitQ.refresh} />
          ) : splitQ.isLoading ? (
            <Note>Loading the split…</Note>
          ) : (
            <Plain wolf={wolf} costQ={costQ} />
          )}
          {counted && (kind === "home" ? <Days split={counted} /> : <Tasks split={counted} tasks={tasks} />)}
        </div>
        <div className="th-col">
          {counted && <Agents split={counted} own={own} />}
          {kind === "feature" && <Branch threadId={threadId} mergeTarget={mergeTarget} />}
          <Helpers running={helpers} split={split} />
        </div>
      </div>
      {(unpriced > 0 || (split?.partial && split.since)) && (
        <Note>
          {unpriced > 0 && `${unpriced} ${unpriced === 1 ? "call has" : "calls have"} no known price and ${unpriced === 1 ? "isn't" : "aren't"} counted. `}
          {split?.partial && split.since && `Counted since ${shortDate(split.since)}; older calls are left out.`}
        </Note>
      )}
    </div>
  );
}
