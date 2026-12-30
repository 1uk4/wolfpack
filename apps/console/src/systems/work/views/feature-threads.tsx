"use client";
// A feature's thread buttons (WK-13) and the graph node's progress panel (WK-08.9), both on the work and thread hooks (work-wolfpack-PPGoE9B).
import { ExternalLink, GitPullRequest, MessageSquare, PanelRightOpen, X } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { refusalText } from "../../../shared/app/refusal";
import { StateBlock } from "../../../shared/ui/page";
import { Hint } from "../../../shared/ui/hint";
import { goTo } from "../../../shared/shell/route-seam";
import { hashRoute } from "../../../shared/manifest";
import { readerHash } from "../links";
import { useFeatureThreads, useOpenFeatureThread, useWorkItem, useWorkWolves, type WorkDetail } from "../api";
import { featureThreadButtons, progressPanel, threadButtonLabel, TONE_LABEL, type FeatureThreadButton } from "../model/threads";
import type { TaskGraphModel } from "../model/task-graph";

const BTN = "inline-flex min-h-11 items-center gap-1 rounded-md border border-border/70 px-3 text-sm hover:bg-accent disabled:opacity-50 md:min-h-8";
const ICON = "inline-flex size-11 items-center justify-center rounded-md border border-border/70 text-muted-foreground hover:text-foreground md:size-8";

/** A feature's buttons: open (creates the thread), go to it, or reopen one the owner closed. Wolves with a live thread come first. */
export function FeatureThreadButtons({ featureId, assignee, saving }: { featureId: string; assignee: string | null; saving: boolean }): ReactNode {
  const wolves = useWorkWolves();
  const threads = useFeatureThreads();
  const open = useOpenFeatureThread();
  const buttons = useMemo(
    () => featureThreadButtons(featureId, wolves.data ?? [], threads.data ?? [], threads.data ? assignee : undefined),
    [featureId, wolves.data, threads.data, assignee],
  );
  const failed = threads.data ? null : threads.error;
  if (buttons.length === 0 && !failed) return null;
  const go = (b: FeatureThreadButton): void => {
    if (b.state === "open" && b.threadId) {
      goTo(hashRoute("/threads", { id: b.threadId }));
      return;
    }
    void open.run({ wolf: b.wolf, workItemId: featureId, ...(b.state === "closed" && b.threadId ? { reopen: b.threadId } : {}) }).then((r) => {
      if (r.ok) goTo(hashRoute("/threads", { id: r.data }));
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 pt-3" data-testid="open-feature-thread">
      {buttons.map((b) => (
        <button
          key={b.wolf}
          type="button"
          data-testid={`feature-thread-${b.wolf}`}
          data-thread-state={b.state}
          disabled={open.busy || (saving && b.state === "none")}
          onClick={() => go(b)}
          className={BTN}
        >
          <MessageSquare aria-hidden="true" className="size-3.5" />
          {threadButtonLabel(b, buttons.length > 1, assignee)}
        </button>
      ))}
      {failed ? <StateBlock kind="error" text={refusalText(failed)} onRetry={() => void threads.refresh()} /> : null}
      {open.error ? (
        <span role="alert" className="text-xs text-destructive">
          {open.error.message}
        </span>
      ) : null}
    </div>
  );
}

const LIVE = {
  working: ["Working", "bg-sky-500 animate-pulse"],
  idle: ["Idle", "bg-muted-foreground/60"],
  "needs-you": ["Needs you", "bg-amber-500"],
} as const;

/** The progress panel of a selected graph node: tone and stage, wolf, the thread's live state, commit and note lines, and the actions. */
export function NodeProgress({
  id,
  model,
  d,
  onClose,
}: {
  id: string;
  model: Extract<TaskGraphModel, { kind: "graph" }>;
  d: WorkDetail;
  onClose: () => void;
}): ReactNode {
  const node = model.nodes.find((n) => n.id === id);
  const item = useWorkItem(id);
  const threads = useFeatureThreads();
  if (!node) return null;
  const row = d.children.find((c) => c.id === id);
  const loading = item.isLoading || threads.isLoading;
  const p = progressPanel(
    {
      id,
      title: node.title,
      kind: node.kind,
      stage: row?.stage ?? "",
      ...(item.data?.record ? { record: item.data.record.record, log: item.data.record.log ?? [] } : {}),
    },
    node.status,
    threads.data ?? [],
    row?.assignee,
  );
  return (
    <section
      data-testid="node-progress"
      aria-label={`Progress of ${node.title}`}
      className="relative mt-3 flex flex-col gap-2 rounded-lg border border-border/70 p-3 text-sm"
    >
      <button type="button" aria-label="Close progress" onClick={onClose} className={`${ICON} absolute right-2 top-2`}>
        <X aria-hidden="true" className="size-4" />
      </button>
      <div className="flex items-center gap-2 pr-12 text-xs text-muted-foreground">
        <span>{TONE_LABEL[p.tone]}</span>
        <span>{p.stage}</span>
        <span>{p.kind}</span>
      </div>
      <h3 className="pr-12 font-medium">{p.title}</h3>
      {loading ? <p className="text-xs text-muted-foreground">Loading…</p> : null}
      <dl className="grid grid-cols-[4rem_1fr] gap-y-1 text-xs">
        <dt className="text-muted-foreground">Wolf</dt>
        <dd>{p.wolf ?? "unassigned"}</dd>
        {p.thread ? (
          <>
            <dt className="text-muted-foreground">Thread</dt>
            <dd className="flex items-center gap-1.5">
              <span aria-hidden="true" className={`size-2 rounded-full ${LIVE[p.thread.live][1]}`} />
              {LIVE[p.thread.live][0]}
            </dd>
          </>
        ) : null}
      </dl>
      {p.commits.length > 0 ? (
        <ul aria-label="Commits" className="font-mono text-xs">
          {p.commits.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      ) : null}
      {p.notes.length > 0 ? (
        <ul aria-label="Notes" className="text-xs text-muted-foreground">
          {p.notes.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      ) : null}
      <div className="flex gap-2">
        {p.thread ? (
          <Hint label="Open thread">
            <a href={p.thread.href} aria-label="Open thread" className={ICON}>
              <ExternalLink aria-hidden="true" className="size-4" />
            </a>
          </Hint>
        ) : null}
        {p.pr ? (
          <Hint label="Open pull request">
            <a href={p.pr} target="_blank" rel="noreferrer" aria-label="Open pull request" className={ICON}>
              <GitPullRequest aria-hidden="true" className="size-4" />
            </a>
          </Hint>
        ) : null}
        <Hint label="Open item">
          <button
            type="button"
            aria-label="Open item"
            onClick={() => goTo(readerHash(new URLSearchParams(window.location.hash.split("?")[1] ?? ""), id))}
            className={ICON}
          >
            <PanelRightOpen aria-hidden="true" className="size-4" />
          </button>
        </Hint>
      </div>
    </section>
  );
}
