"use client";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import type { SubagentSummary } from "@wolfpack/protocol";
import { useSubagentModal } from "../../app/subagent-opener";
import { cn } from "../../ui/cn";
import { WorkingShimmer } from "../../ui/working-shimmer";
import { Bot, X } from "lucide-react";
import { Hint } from "../../ui/hint";
import { useRouteDrag, wolfHex } from "../sidebar-parts";
import { markFailureSeen } from "../seen-failures";
import { FailedLabel } from "./state-line";

export const isRunning = (t: { state?: string | undefined; status?: string | undefined }): boolean => t.state === "running" || t.status === "busy";

/** What a nested subagent row reads from a thread (a sidebar summary or the chat bar's BarThread). */
export type SubagentRowThread = { id: string; title: string; status?: string; agent?: string; state?: string; parentThreadId?: string; finishedAt?: string };

export function SubagentRow({
  t,
  route,
  active,
  selected = false,
  offline = false,
  dot,
  wolf,
  afterOpen,
  testid = "session-row",
  indent = "3.25rem",
  dismissable = false,
}: {
  t: SubagentRowThread;
  route: string;
  active: boolean;
  selected?: boolean;
  offline?: boolean;
  dot: string | undefined;
  wolf: { color?: string | undefined } | undefined;
  afterOpen?: () => void;
  testid?: string;
  indent?: string | null;
  dismissable?: boolean;
}): ReactNode {
  const opener = useSubagentModal();
  const running = isRunning(t);
  const openPane = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    markFailureSeen(t);
    opener.openSubagent({ ...t, kind: "subagent", parentThreadId: t.parentThreadId ?? "" } as unknown as SubagentSummary);
    afterOpen?.();
  };
  const drag = useRouteDrag(route);
  const dismiss = (e: MouseEvent<HTMLElement>) => {
    const links = [...(e.currentTarget.closest("aside")?.querySelectorAll<HTMLElement>('[data-testid="session-row"]') ?? [])];
    const at = links.findIndex((a) => a.dataset["thread"] === t.id);
    (links[at + 1] ?? links[at - 1])?.focus();
    markFailureSeen(t);
  };
  const accent = { "--thread-accent": dot ?? "transparent", "--helper-indent": indent ?? undefined } as CSSProperties;
  return (
    <div
      data-testid="row-wrap"
      className={cn(
        "relative flex items-center rounded-md text-xs leading-5 text-muted-foreground transition-colors hover:bg-accent",
        offline && "opacity-50",
        active && "bg-accent text-foreground shadow-[inset_2px_0_0_var(--thread-accent)]",
        selected && !active && "bg-accent/60 ring-1 ring-border",
      )}
      style={accent}
    >
      {indent === null ? null : <span aria-hidden="true" className="absolute inset-y-0 left-(--helper-indent) w-px bg-border" />}
      <a
        href={`#${route}`}
        {...(drag as object)}
        onClick={openPane}
        aria-current={active ? "page" : undefined}
        data-testid={testid}
        data-thread={t.id}
        data-selected={selected || undefined}
        data-offline={offline || undefined}
        title={offline ? "offline" : undefined}
        data-compact="true"
        className={cn(
          "flex min-h-7 min-w-0 grow items-center gap-1.5 pr-2 max-md:min-h-11",
          indent === null ? "pl-2.5" : "pl-[calc(var(--helper-indent)+0.75rem)]",
        )}
      >
        <span data-testid="subagent-glyph" className={cn("inline-flex shrink-0", t.state === "failed" && "text-destructive")}>
          {running ? (
            <WorkingShimmer icon="bot" size="inline" color={wolfHex(wolf?.color) ?? "currentColor"} />
          ) : (
            <Bot className="size-[13px]" aria-hidden="true" />
          )}
        </span>
        <span className="min-w-0 grow truncate">
          <span className="font-prose">{t.title}</span>
          <span> · {t.agent ?? "agent"}</span>
        </span>
        {t.state === "failed" ? <FailedLabel /> : null}
      </a>
      {dismissable && t.state === "failed" ? (
        <Hint label={`Dismiss failed ${t.title}`}>
          <button
            type="button"
            aria-label={`Dismiss failed ${t.title}`}
            onClick={dismiss}
            className={"hit-area mr-1 flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-muted max-md:mx-2.5"}
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </Hint>
      ) : null}
    </div>
  );
}
