"use client";
// One panel at the top of a thread: a one-line summary (context, feature progress, pin count); open, the context gauge, the feature graph,
// the task list (rows open the item) and every pin with an unpin control. The bound feature's title is a heading above the graph (the bound task's id when there is no feature); the task pin is not listed. Data comes in as props; the panel reads only the pin store.
import { useState, type ReactNode } from "react";
import { Ban, ChevronDown, ChevronRight, Circle, CircleCheck, CircleDot, CircleSlash, Frame, Pin as PinIcon, X } from "lucide-react";

/** Task status as an icon (the status word stays in the label for screen readers and the tooltip). */
const statusIcon = (s: string): ReactNode => {
  const c = "size-3.5 shrink-0";
  if (s === "done") return <CircleCheck aria-hidden className={`${c} text-status-online`} />;
  if (s === "doing") return <CircleDot aria-hidden className={`${c} text-primary`} />;
  if (s === "blocked") return <Ban aria-hidden className={`${c} text-status-attention`} />;
  if (s === "skipped") return <CircleSlash aria-hidden className={`${c} text-muted-foreground`} />;
  return <Circle aria-hidden className={`${c} text-muted-foreground`} />;
};
import type { ThreadContext } from "@wolfpack/protocol";
import type { FeatureModel } from "../model/feature-progress";
import { statusParts } from "../model/status-panel";
import { ProgressRing } from "../../../shared/ui/progress-ring";
import { contextView } from "../model/thread-context";
import { unpin, useThreadPins, type StoredPin } from "../model/pin-store";
import type { Pin } from "../model/pins";
import { cn } from "../../../shared/ui/cn";
import { hitArea } from "../../../shared/ui/hit-area";
import { FeatureProgressPanel } from "./feature-progress";

export interface StatusPanelProps {
  threadId: string;
  /** Context stats from the page's useThreadContext; null until known. */
  context: ThreadContext | null;
  /** The bound task's feature; null on the home thread (no feature section). */
  feature: FeatureModel | null;
  objects: readonly Pin[];
  /** The bound work item id; the heading falls back to it when there is no feature. */
  boundTask?: string | undefined;
  /** The bound item's own title (the task chip shows it; a feature binding shows the feature's). */
  boundTitle?: string | undefined;
  /** The owner hid the task chip for this item. */
  taskHidden?: boolean | undefined;
  onHideTask?: (() => void) | undefined;
  onOpenWork?: ((id: string) => void) | undefined;
  onOpenView?: ((kind: string, id: string) => void) | undefined;
  /** The thread's git row (base → branch, worktree, ahead); renders nothing without a branch. */
  gitRow?: ReactNode;
  /** Compacts the thread and refreshes its context; absent on a read-only source (no button). */
  onCompact?: (() => Promise<unknown>) | undefined;
  turnRunning?: boolean | undefined;
  compactionSize?: ReactNode;
}

function pinLabel(p: StoredPin, objects: readonly Pin[]): string {
  const o = objects.find((x) => x.type === p.kind && x.objectId === p.id);
  return (o && "title" in o.data && o.data.title) || p.title || p.id;
}

export function StatusPanel({
  threadId,
  context,
  feature,
  objects,
  boundTask,
  boundTitle,
  taskHidden = false,
  onHideTask,
  onOpenWork,
  onOpenView,
  gitRow,
  onCompact,
  turnRunning = false,
  compactionSize,
}: StatusPanelProps): ReactNode {
  // The bound-task pin (agent pin tool objectId "task") stays in the store but is not counted as a pin: the task chip in the strip carries it.
  const pins = useThreadPins(threadId).filter((p) => p.kind !== "task");
  // Own flag (the pin store's expanded slot only accepts refs of existing pins); collapsed every time the thread opens.
  const [tasksOpen, setTasksOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen(!open);
  const [busy, setBusy] = useState(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  const compact = async () => {
    if (!onCompact) return;
    setBusy(true);
    setCompactError(null);
    try {
      await onCompact();
    } catch (e) {
      setCompactError(e instanceof Error ? e.message : "Compaction failed");
    } finally {
      setBusy(false);
    }
  };
  const failure = compactError ?? (context?.compactError ? `Compaction failed: ${context.compactError}` : null);
  const view = context ? contextView(context) : null;
  const Chevron = open ? ChevronDown : ChevronRight;
  const tasks = feature?.graph.nodes ?? [];
  return (
    <div data-testid="status-panel" className="mx-auto w-full max-w-3xl px-3 py-1">
      <div className="pointer-events-auto rounded-md border border-border bg-card text-sm shadow-md">
        <button
          type="button"
          data-testid="status-panel-toggle"
          aria-expanded={open}
          onClick={toggle}
          className="flex min-h-11 w-full min-w-0 items-center gap-1.5 px-2.5 text-left"
        >
          <Chevron aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          {(() => {
            const parts = statusParts({ context, feature, pinCount: pins.length });
            return (
              <span data-testid="status-summary" className="flex min-w-0 items-center gap-1.5 truncate">
                <span className="truncate">{parts.context}</span>
                {feature && parts.tasks && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex shrink-0 items-center gap-1.5">
                      <ProgressRing done={feature.shipped} total={feature.total} size={8}>
                        <span aria-hidden="true" className="size-2" />
                      </ProgressRing>
                      {parts.tasks}
                    </span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span className="shrink-0">{parts.pins}</span>
              </span>
            );
          })()}
        </button>
        {(pins.length > 0 || (boundTask && !taskHidden)) && (
          <ul aria-label="Pinned" data-testid="status-strip" className="flex items-center gap-1 overflow-x-auto px-2 pb-1 [scrollbar-width:none]">
            {boundTask && !taskHidden && (
              <li data-testid="status-task" className="flex shrink-0 items-center rounded-full border border-border bg-muted/40 pl-2">
                <button type="button" onClick={() => onOpenWork?.(boundTask)} className="flex min-h-11 max-w-56 min-w-0 items-center gap-1.5 text-left text-xs">
                  <PinIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{boundTitle ?? boundTask}</span>
                </button>
                <button
                  type="button"
                  aria-label={`Hide task ${boundTitle || boundTask}`}
                  onClick={onHideTask}
                  className={cn("mx-1 inline-flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-accent before:-inset-2.5", hitArea)}
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </li>
            )}
            {pins.map((p) => {
              const label = pinLabel(p, objects);
              return (
                <li
                  key={`${p.kind}:${p.id}`}
                  data-testid="status-pin"
                  className="flex shrink-0 items-center rounded-full border border-border bg-muted/40 pl-2"
                >
                  <button
                    type="button"
                    onClick={() => onOpenView?.(p.kind, p.id)}
                    className="flex min-h-11 max-w-56 min-w-0 items-center gap-1.5 text-left text-xs"
                  >
                    {p.kind === "frame" ? (
                      <Frame data-testid="status-pin-frame" aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                    ) : (
                      <PinIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate">{label}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Unpin ${label}`}
                    onClick={() => unpin(threadId, p)}
                    className={cn("mx-1 inline-flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-accent before:-inset-2.5", hitArea)}
                  >
                    <X aria-hidden="true" className="size-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {open && (
          <div
            data-testid="status-panel-body"
            className="flex max-h-[calc(var(--dvh)*0.6)] md:max-h-[calc(var(--dvh)*0.5)] flex-col gap-3 overflow-y-auto border-t border-border px-3 py-2"
          >
            {gitRow && (
              <section aria-label="Git" data-testid="status-git" className="empty:hidden">
                {gitRow}
              </section>
            )}
            <section aria-label="Context">
              {view && context ? (
                <div className="flex flex-col gap-1">
                  <div
                    aria-label="Context used"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    {...(view.percent !== null ? { role: "meter", "aria-valuenow": view.percent } : {})}
                    className="relative h-1.5 w-full overflow-hidden rounded bg-muted"
                  >
                    <div className={cn("h-full", view.warn ? "bg-status-attention" : "bg-primary")} style={{ width: `${Math.min(view.percent ?? 0, 100)}%` }} />
                    {context.window && context.startAt !== undefined && (
                      <span
                        aria-hidden="true"
                        data-testid="compaction-mark"
                        className="absolute inset-y-0 w-0.5 bg-foreground/60"
                        style={{ left: `${Math.min((context.startAt / context.window) * 100, 100)}%` }}
                      />
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xs text-muted-foreground">{context.compacting ? "Compacting…" : view.label}</p>
                    {onCompact && (
                      <button
                        type="button"
                        aria-label="Compact the context"
                        disabled={turnRunning || context.compacting || busy}
                        onClick={() => void compact()}
                        className="inline-flex min-h-11 items-center rounded-md px-2 text-xs hover:bg-muted disabled:opacity-50"
                      >
                        Compact
                      </button>
                    )}
                    {compactionSize}
                  </div>
                  {failure && (
                    <p role="alert" className="text-xs text-destructive">
                      {failure}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Context unknown.</p>
              )}
            </section>
            {(feature ?? boundTask) && (
              <section aria-label="Feature progress">
                {(() => {
                  const id = feature?.featureId ?? boundTask!;
                  const title = feature ? `${feature.title} · ${feature.label}` : boundTask!;
                  return (
                    <button
                      type="button"
                      data-testid="status-heading"
                      title={title}
                      onClick={() => onOpenWork?.(id)}
                      className="mb-1 flex min-h-11 w-full min-w-0 items-center gap-2 text-left text-sm font-medium"
                    >
                      {feature && (
                        <ProgressRing done={feature.shipped} total={feature.total} size={10}>
                          <span aria-hidden="true" className="size-2.5" />
                        </ProgressRing>
                      )}
                      <span className="min-w-0 truncate">{title}</span>
                    </button>
                  );
                })()}
                {feature && <FeatureProgressPanel model={feature} />}
              </section>
            )}
            {feature && (
              <section aria-label="Tasks">
                {/* The dependency graph carries the tasks; the list is secondary and starts hidden (owner, 2026-12-09). */}
                <button
                  type="button"
                  data-testid="status-tasks-toggle"
                  aria-expanded={tasksOpen}
                  onClick={() => setTasksOpen((v) => !v)}
                  className="flex min-h-11 items-center gap-1 text-xs text-muted-foreground hover:text-foreground sm:min-h-7"
                >
                  {tasksOpen ? <ChevronDown aria-hidden="true" className="size-3.5" /> : <ChevronRight aria-hidden="true" className="size-3.5" />}
                  Tasks ({tasks.length})
                </button>
                {tasksOpen && (
                  <ul data-testid="status-tasks" className="flex flex-col">
                    {tasks.map((n) => (
                      <li key={n.id}>
                        <button
                          type="button"
                          title={`${n.status}: ${n.label}`}
                          onClick={() => onOpenWork?.(n.id)}
                          className="flex min-h-11 w-full items-center gap-2 text-left text-xs sm:min-h-7"
                        >
                          {statusIcon(n.status)}
                          <span className="sr-only">{n.status}:</span>
                          <span className="min-w-0 truncate">{n.label}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
