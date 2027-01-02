"use client";
import { ArrowLeftIcon, RepeatIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useLoopRun, useLoopRunStart } from "../../../systems/loops/hooks";
import type { AttachedRef } from "../../thread/chat-bar";
import { WantedGone } from "./wanted-card";

function runTime(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const day = d.toDateString() === new Date().toDateString() ? "today" : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return `${day} ${time}`;
}

export function FinishedRunMeta({ threadId }: { threadId: string }): ReactNode {
  const workId = useLoopRun(threadId).thread?.boundWorkItem;
  const startedAt = useLoopRunStart(workId, threadId);
  return (
    <div data-testid="chat-bar-finished-run" className="flex min-w-0 items-center gap-2 px-1.5 pt-1 font-ui text-xs max-md:pt-2 text-muted-foreground">
      <RepeatIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{startedAt ? `Loop run · ${runTime(startedAt)}` : "Loop run"}</span>
      <span className="shrink-0 rounded border px-1.5">Finished</span>
    </div>
  );
}

export function RunReplyHint(): ReactNode {
  return (
    <p data-testid="chat-bar-run-hint" className="px-3 pb-2 font-ui text-xs text-muted-foreground">
      Replying continues this run's thread. The next scheduled run starts fresh.
    </p>
  );
}

export function BackToThread<T extends { id: string; title: string; kind?: string }>({
  to,
  threads,
  titleOf,
  onBack,
}: {
  to: AttachedRef | null;
  threads: Readonly<Record<string, readonly T[] | undefined>>;
  titleOf: (thread: T, wolf: string) => string;
  onBack: ((to: AttachedRef) => unknown) | undefined;
}): ReactNode {
  if (!to) return <WantedGone />;
  const thread = threads[to.wolf]?.find((t) => t.id === to.threadId);
  const title = thread ? titleOf(thread, to.wolf) : (to.slug ?? to.threadId);
  return (
    <>
      <WantedGone />
      <button
        type="button"
        data-testid="chat-bar-back"
        disabled={!onBack}
        onClick={() => void onBack?.(to)}
        title={`Back to ${title}`}
        className="pointer-events-auto mb-1.5 flex min-h-11 w-fit max-w-full shrink-0 items-center gap-1.5 self-start rounded-full border bg-card px-3.5 font-ui text-xs font-semibold text-foreground hover:bg-accent disabled:opacity-60"
      >
        <ArrowLeftIcon aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 truncate">Back to {title}</span>
      </button>
    </>
  );
}
