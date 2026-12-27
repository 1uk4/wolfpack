"use client";

/**
 * "Use the thread below": pages that show a thread advertise its id here while mounted and visible; the bar's icon beside the wolf pill points
 * the floating chat at it. One thread: a plain button; several: a short list. Only threads the lists know and that are still open (no settled subagent) are offered.
 */
import { ArrowDownToLineIcon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import type { AttachedRef } from "../../thread/chat-bar";
import { threadSlug } from "../../thread/thread-adapter";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../ui/dropdown-menu";
import { cn } from "../../ui/cn";
import { BAR_ICON, BAR_ICON_BUTTON } from "../bar-icon-button";
import { useAttachedThread } from "../attached-thread";
import { isSettled, type SubagentState } from "../../thread/subagents";

let entries: readonly { threadId: string }[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const snapshot = () => entries;

function advertise(threadId: string): () => void {
  const mine = { threadId };
  entries = [...entries, mine];
  emit();
  return () => {
    entries = entries.filter((e) => e !== mine);
    emit();
  };
}

/** Register the thread this view shows while it is mounted and `active`. */
export function useAdvertiseThread(threadId: string | undefined, active = true): void {
  useEffect(() => (threadId && active ? advertise(threadId) : undefined), [threadId, active]);
}

/** `onAttach` undefined: switching is not possible right now (a send is in flight), so the button is disabled. */
export function ThreadBelowButton({ onAttach }: { onAttach: ((ref: AttachedRef) => void) | undefined }): ReactNode {
  const api = useAttachedThread();
  const all = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (!api) return null;
  const list = [...new Set(all.map((e) => e.threadId))].flatMap((threadId) => {
    const wolf = threadId.slice(0, Math.max(0, threadId.indexOf("/")));
    const row = api.threads[wolf]?.find((t) => t.id === threadId);
    if (!row || row.closed || isSettled(row as { state?: SubagentState }) || row.kind === "process" || threadId === api.attached?.threadId) return [];
    return [{ wolf, threadId, title: row.kind === "home" ? wolf : row.title }];
  });
  if (list.length === 0) return null;
  const go = ({ wolf, threadId }: { wolf: string; threadId: string }) => onAttach?.({ wolf, threadId, slug: threadSlug(wolf, threadId) });
  const cls = cn(BAR_ICON_BUTTON, "relative shrink-0");
  const label = "Use the thread below";
  const icon = <ArrowDownToLineIcon aria-hidden className={BAR_ICON} />;
  if (list.length === 1)
    return (
      <button type="button" data-testid="thread-below" aria-label={label} title={label} disabled={!onAttach} onClick={() => go(list[0]!)} className={cls}>
        {icon}
      </button>
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger data-testid="thread-below" aria-label={label} title={label} disabled={!onAttach} className={cls}>
        {icon}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {list.map((t) => (
          <DropdownMenuItem key={t.threadId} data-testid="thread-below-item" onSelect={() => go(t)}>
            {t.title}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
