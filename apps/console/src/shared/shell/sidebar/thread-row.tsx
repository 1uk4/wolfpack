"use client";
import { Bot } from "lucide-react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { cn } from "../../ui/cn";
import { ProgressRing } from "../../ui/progress-ring";
import { WorkingShimmer } from "../../ui/working-shimmer";
import type { WolfCounts } from "../../thread/thread-lists";
import type { FrameWolf, useFrameThreadActions } from "../frame-data";
import { FoldButton, RowMenu, WolfPrefsMenu, WolfRowBody, useRouteDrag, useWolfHandle, wolfHex, type WolfFold, type WolfMenuProps } from "../sidebar-parts";

export const threadRoute = (id: string) => `/threads?id=${encodeURIComponent(id)}`;
/** The closing reason a thread carries when the owner closed it (a graduation reads differently and cannot be reopened). */
const CLOSED_BY_OWNER = "Closed by you";

function metaOf(t: AnyThreadSummary): string {
  if (t.parentThreadId !== undefined) return t.agent ?? "agent";
  if (t.status === "needs-you") return "needs you";
  if (t.status === "busy") return "Working…";
  if (t.closed) return "closed";
  return "";
}

interface RowProps {
  t: AnyThreadSummary;
  active: boolean;
  selected: boolean;
  offline: boolean;
  dot: string | undefined;
  progress?: { done: number; total: number } | undefined;
  wolf: FrameWolf | undefined;
  counts?: WolfCounts | undefined;
  menu: WolfMenuProps | undefined;
  fold?: WolfFold | undefined;
  running?: number;
  go: (route: string, e: MouseEvent) => void;
  onRemove: (t: AnyThreadSummary) => void;
  actions: ReturnType<typeof useFrameThreadActions>;
  reload: () => void;
  /** Shows a failed Close or Reopen to the owner. */
  onError: (message: string | null) => void;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : "try again";
}

export function Row({
  t,
  active,
  selected,
  offline,
  dot,
  progress,
  wolf,
  counts,
  menu,
  fold,
  running = 0,
  go,
  onRemove,
  actions,
  reload,
  onError,
}: RowProps): ReactNode {
  const route = threadRoute(t.id);
  const home = t.kind === "home";
  const handle = useRouteDrag(route, useWolfHandle(home ? menu : undefined));
  const meta = metaOf(t);
  const working = t.status === "busy";
  const accent = { "--thread-accent": dot ?? "transparent" } as CSSProperties;
  const common = {
    href: `#${route}`,
    onClick: (e: MouseEvent) => go(route, e),
    "aria-current": active ? ("page" as const) : undefined,
    "data-testid": "session-row",
    "data-selected": selected || undefined,
    "data-offline": offline || undefined,
    title: offline ? "offline" : undefined,
    style: accent,
  };
  if (home && wolf) {
    return (
      <div className={cn("group/row relative", offline && "opacity-50")} data-testid="row-wrap">
        {fold ? <FoldButton testid="wolf-fold" wolf={wolf.name} label={wolf.name} fold={fold} /> : null}
        <a
          {...common}
          {...(handle as object)}
          className={cn(
            "relative mb-0.5 flex min-h-11 w-full items-center gap-2 rounded-lg py-2 pl-8 pr-3 text-left transition-colors hover:bg-accent max-md:pl-11",
            menu && "pr-9 max-md:pr-12",
            active && "bg-accent shadow-[inset_2px_0_0_var(--thread-accent)]",
            selected && !active && "bg-accent/60 ring-1 ring-border",
          )}
        >
          {t.status === "needs-you" && !active ? (
            <span data-testid="needs-you-dot" role="img" aria-label="Needs you" className="size-2 shrink-0 rounded-full bg-primary" />
          ) : null}
          <WolfRowBody wolf={wolf} counts={counts} working={working} subtitle={meta || undefined} />
        </a>
        {menu ? <WolfPrefsMenu {...menu} /> : null}
      </div>
    );
  }
  const feature = t.kind === "feature";
  const closed = t.closed === true || t.archived === true;
  const menuItems = feature
    ? closed
      ? [
          ...(t.closedReason === CLOSED_BY_OWNER
            ? [
                {
                  id: "reopen",
                  label: "Reopen",
                  onPick: () =>
                    void actions.reopen(t.id).then(
                      () => {
                        onError(null);
                        reload();
                      },
                      (e: unknown) => onError(`Could not reopen the thread: ${errText(e)}`),
                    ),
                },
              ]
            : []),
          { id: "remove", label: "Remove…", onPick: () => onRemove(t) },
        ]
      : [
          {
            id: "close",
            label: "Close thread",
            onPick: () =>
              void actions.close(t.id).then(
                () => {
                  onError(null);
                  reload();
                },
                (e: unknown) => onError(`Could not close the thread: ${errText(e)}`),
              ),
          },
        ]
    : [];
  return (
    <div className="group/row relative" data-testid="row-wrap">
      {fold ? <FoldButton testid="thread-fold" label={`helpers of ${t.title}`} fold={fold} className="left-4 w-6 max-md:left-2" /> : null}
      <a
        {...common}
        {...(handle as object)}
        className={cn(
          "relative flex min-h-9 w-full items-center gap-2 rounded-lg py-1 pl-10 pr-3 text-left text-sm transition-colors hover:bg-accent max-md:min-h-11 max-md:pl-[3.25rem]",
          offline && "opacity-50",
          (menuItems.length > 0 || (home && menu)) && "pr-9 max-md:pr-12",
          active && "bg-accent shadow-[inset_2px_0_0_var(--thread-accent)]",
          selected && !active && "bg-accent/60 ring-1 ring-border",
        )}
      >
        {!home ? (
          <ProgressRing done={progress?.done ?? 0} total={progress?.total ?? 0} size={13}>
            <span data-testid="thread-wolf-mark" className="grid size-[13px] shrink-0 place-items-center">
              <WorkingShimmer size="inline" working={working} color={wolfHex(wolf?.color) ?? "currentColor"} />
            </span>
          </ProgressRing>
        ) : null}
        {t.status === "needs-you" && !active ? (
          <span data-testid="needs-you-dot" role="img" aria-label="Needs you" className="size-2 shrink-0 rounded-full bg-primary" />
        ) : null}
        <span className="min-w-0 grow">
          <span className="flex items-center gap-1.5 truncate font-prose">
            <span className="truncate">{t.title}</span>
          </span>
          {meta ? (
            <span data-testid="session-meta" className={`block truncate text-xs ${working ? "text-foreground" : "text-muted-foreground"}`}>
              {meta}
            </span>
          ) : null}
        </span>
        {running > 0 ? (
          <span
            role="img"
            aria-label={`${running} ${running === 1 ? "helper" : "helpers"} running`}
            title="Helpers running"
            className="flex shrink-0 items-center gap-0.5 text-xs tabular-nums text-muted-foreground"
          >
            <Bot className="size-3" aria-hidden="true" />
            {running}
          </span>
        ) : null}
      </a>
      {menuItems.length > 0 ? <RowMenu label="Thread actions" testid="row-actions" items={menuItems} /> : null}
      {home && menu ? <WolfPrefsMenu {...menu} /> : null}
    </div>
  );
}
