"use client";
// The pieces of the sidebar that are not the list itself: the wolf long-press sheet and prefs menu, the wolf header row, the thread row
// menu with its remove confirmation, and the footer's notify toggle. Data comes in through props or ./frame-data.
import { WorkingShimmer } from "../ui/working-shimmer";
import { Bot, ChevronDown, ChevronRight, Eye, MessageSquare, Moon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, CSSProperties, HTMLAttributes, MouseEvent, ReactNode } from "react";
import { THREAD_COLORS } from "@wolfpack/protocol";
import { cn } from "../ui/cn";
import { pushEscLayer } from "../ui/dismiss";
import { createLongPress } from "../ui/long-press";
import { Hint } from "../ui/hint";
import { WolfpackMark } from "../ui/wolfpack-mark";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { ROUTE_DRAG } from "../panes/route-drag";
import { useFramePush, type FrameWolf } from "./frame-data";
import { hashRoute } from "../manifest";
import { ageText } from "./needs-you-model";
import { wolfLink } from "../thread/thread-state";
import { hasAttention, type Attention } from "../thread/attention";
import { AwayLabel, RolledUp } from "./sidebar/state-line";
import type { WolfCounts } from "../thread/thread-lists";

export type WolfMenuProps = { wolf: string; pinned: boolean; hidden: boolean; onPin: () => void; onHide: () => void; onSheet: () => void };

/** The drag payload type for moving a wolf into or out of the Den. */
export const WOLF_DRAG = "application/x-wolfpack-wolf";
const LONG_PRESS_SHEET_MS = 500;

/** The hex of a wolf's chosen colour, or undefined (automatic). */
export const wolfHex = (color: string | undefined): string | undefined =>
  color && Object.prototype.hasOwnProperty.call(THREAD_COLORS, color) ? (THREAD_COLORS as Record<string, string>)[color] : undefined;

/** The orchestrator mark in the wolf's colour (muted when it has none). */
export function OrchestratorMark({ hex }: { hex: string | undefined }): ReactNode {
  return (
    <span
      data-testid="orchestrator-icon"
      role="img"
      aria-label="Orchestrator"
      className={cn("inline-flex size-[1em] shrink-0", !hex && "text-muted-foreground")}
      style={hex ? { color: hex } : undefined}
    >
      <WolfpackMark className="size-full" />
    </span>
  );
}

/** Drag props that carry `route` to the main area (work-wolfpack-FG9xqgp). Desktop with a fine pointer only; nothing on touch. */
export function useRouteDrag(route: string, inner?: HTMLAttributes<HTMLElement>): HTMLAttributes<HTMLElement> {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    setCoarse(typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches);
  }, []);
  if (coarse) return inner ?? {};
  return {
    ...inner,
    draggable: true,
    onDragStart: (e) => {
      inner?.onDragStart?.(e);
      e.dataTransfer.setData(ROUTE_DRAG, route);
      if (e.dataTransfer.effectAllowed === "uninitialized") e.dataTransfer.effectAllowed = "copyMove";
    },
  };
}

/** A section entry of the sidebar nav: a link that is also a route drag source. */
export function SectionLink({
  path,
  label,
  icon: Icon,
  current,
  go,
  children,
}: {
  path: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  current: "page" | undefined;
  go: (route: string, e: MouseEvent) => void;
  children?: ReactNode;
}): ReactNode {
  const drag = useRouteDrag(path);
  return (
    <a
      href={`#${path}`}
      {...(drag as object)}
      onClick={(e) => go(path, e)}
      aria-current={current}
      className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
    >
      <Icon className="size-3" />
      {label}
      {children}
    </a>
  );
}

/** A wolf's label as a Den handle: draggable with a mouse, a long press (touch) opens the Hide/Show sheet. */
export function useWolfHandle(menu?: WolfMenuProps): HTMLAttributes<HTMLElement> {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    setCoarse(typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches);
  }, []);
  const latest = useRef(menu);
  latest.current = menu;
  const press = useMemo(
    () =>
      createLongPress(
        () => latest.current?.onSheet(),
        () => {},
        LONG_PRESS_SHEET_MS,
      ),
    [],
  );
  useEffect(() => press.dispose, [press]);
  if (!menu) return {};
  return {
    draggable: !coarse,
    onDragStart: (e) => {
      e.dataTransfer.setData(WOLF_DRAG, menu.wolf);
      e.dataTransfer.effectAllowed = "move";
    },
    onPointerDown: press.down,
    onPointerMove: press.move,
    onPointerUp: press.end,
    onPointerCancel: press.end,
    onClickCapture: (e) => {
      if (press.swallowClick()) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    onContextMenu: coarse ? (e) => e.preventDefault() : undefined,
    style: coarse ? ({ WebkitTouchCallout: "none", userSelect: "none" } as CSSProperties) : undefined,
  };
}

/** The phone's long-press sheet: move the wolf to the Den, or show it again. */
export function WolfSheet({ wolf, inDen, onToggle, onClose }: { wolf: string; inDen: boolean; onToggle: () => void; onClose: () => void }): ReactNode {
  const first = useRef<HTMLButtonElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    first.current?.focus();
    const pop = pushEscLayer(() => closeRef.current());
    return () => {
      pop();
      back?.focus?.();
    };
  }, []);
  const btn = "flex min-h-11 w-full items-center gap-3 rounded-xl px-4 text-left text-base hover:bg-accent";
  return (
    <div data-testid="wolf-sheet" role="dialog" aria-modal="true" aria-label={`${wolf} actions`} className="fixed inset-0 z-40 flex items-end">
      <button type="button" aria-label="Close" tabIndex={-1} className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div className="relative w-full space-y-1 rounded-t-2xl border-t border-border bg-card p-2 pb-[max(0.5rem,var(--safe-bottom))] shadow-lg">
        <div className="px-4 py-1 text-xs uppercase tracking-widest text-muted-foreground/70">{wolf}</div>
        <button type="button" ref={first} data-testid="wolf-sheet-toggle" onClick={onToggle} className={btn}>
          {inDen ? <Eye className="size-5" aria-hidden="true" /> : <Moon className="size-5" aria-hidden="true" />}
          {inDen ? "Show" : "Hide to Den"}
        </button>
        <button type="button" onClick={onClose} className={cn(btn, "justify-center border border-border bg-background font-medium")}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** A small ⋯ menu pinned at a row's right edge: hover-revealed on desktop, always visible on a phone (no hover there). */
export function RowMenu({ label, testid, items }: { label: string; testid: string; items: { id: string; label: string; onPick: () => void }[] }): ReactNode {
  return (
    <span
      role="presentation"
      className="absolute right-1 top-1 inline-flex shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 max-md:opacity-100 has-[[aria-expanded=true]]:opacity-100"
      onClick={(e) => e.stopPropagation()}
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          data-testid={`${testid}-button`}
          aria-label={label}
          className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-md:size-11"
        >
          ⋯
        </DropdownMenuTrigger>
        <DropdownMenuContent data-testid={`${testid}-menu`} className="min-w-36">
          {items.map((i) => (
            <DropdownMenuItem key={i.id} data-testid={`${testid}-${i.id}`} onSelect={i.onPick}>
              {i.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

/** The wolf's ⋯ menu: Pin / Hide. */
export function WolfPrefsMenu({ pinned, hidden, onPin, onHide }: WolfMenuProps): ReactNode {
  return (
    <RowMenu
      label="Wolf actions"
      testid="wolf-menu"
      items={[
        ...(hidden ? [] : [{ id: "pin", label: pinned ? "Unpin" : "Pin", onPick: onPin }]),
        { id: "hide", label: hidden ? "Show" : "Move to Den", onPick: onHide },
      ]}
    />
  );
}

const counted = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The wolf's liveness beside its group, never colour alone: out of reach says so; online shows its thread and sub-agent counts, when known. */
export function WolfBadge({ wolf, counts, bare = false }: { wolf: FrameWolf; counts?: WolfCounts | undefined; bare?: boolean }): ReactNode {
  const link = wolfLink(wolf, Date.now());
  const shown = link === "online" && !bare ? counts : undefined;
  const words = shown ? `, ${counted(shown.threads, "thread")}, ${counted(shown.subagents, "sub-agent")}` : "";
  return (
    <span
      role="status"
      aria-label={`${wolf.name}, ${link}${words}`}
      data-testid="wolf-badge"
      data-online={wolf.online}
      className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-muted-foreground"
    >
      {link !== "online" ? <AwayLabel link={link} /> : null}
      {shown ? (
        <>
          <Hint label={counted(shown.threads, "thread")}>
            <span aria-hidden="true" data-testid="wolf-threads" className="flex items-center gap-0.5">
              <MessageSquare className="size-3" />
              {shown.threads}
            </span>
          </Hint>
          <Hint label={`${counted(shown.subagents, "sub-agent")} running`}>
            <span aria-hidden="true" data-testid="wolf-subagents" className="flex items-center gap-0.5">
              <Bot className="size-3" />
              {shown.subagents}
            </span>
          </Hint>
        </>
      ) : null}
    </span>
  );
}

export type WolfFold = { expanded: boolean; onToggle: () => void };

/** The wolf row's content, shared by the home-thread link and the header with no thread: mark, name, subtitle, presence. While `working` the mark itself is the shimmer, so the subtitle carries text only. */
export function WolfRowBody({
  wolf,
  counts,
  subtitle,
  working = false,
  below,
  figures,
  ring,
}: {
  wolf: FrameWolf;
  counts?: WolfCounts | undefined;
  subtitle?: ReactNode;
  /** The wolf's own figures, shown while there is no state or last-seen line. */
  figures?: ReactNode;
  /** Its machine's load ring. */
  ring?: ReactNode;
  working?: boolean;
  below?: Attention | undefined;
}): ReactNode {
  const now = Date.now();
  const lastSeen = wolf.lastSeenAt && wolfLink(wolf, now) === "offline" ? `Last seen ${ageText(wolf.lastSeenAt, now)}` : undefined;
  const second = subtitle ?? lastSeen;
  return (
    <>
      <span className="min-w-0 grow">
        <span className={cn("flex items-center gap-1.5 truncate font-prose", !wolf.online && "opacity-50")}>
          {working ? <WorkingShimmer size="inline" color={wolfHex(wolf.color) ?? "currentColor"} /> : <OrchestratorMark hex={wolfHex(wolf.color)} />}
          <span className="truncate">{wolf.name}</span>
        </span>
        {second ? (
          <span data-testid="session-meta" className="block truncate text-xs text-muted-foreground">
            {second}
          </span>
        ) : figures ? (
          <span className="block truncate text-xs text-muted-foreground empty:hidden">{figures}</span>
        ) : null}
      </span>
      <RolledUp attention={below} />
      <WolfBadge wolf={wolf} counts={counts} bare={hasAttention(below)} />
      {ring}
    </>
  );
}

/** A row's fold control at its left edge: its own button (never navigates), 44px wide on touch. */
export function FoldButton({
  label,
  fold,
  testid,
  wolf,
  className,
}: {
  label: string;
  fold: WolfFold;
  testid: string;
  wolf?: string | undefined;
  className?: string;
}): ReactNode {
  const Chevron = fold.expanded ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      data-testid={testid}
      data-wolf={wolf}
      aria-expanded={fold.expanded}
      aria-label={`${fold.expanded ? "Fold" : "Unfold"} ${label}`}
      onClick={fold.onToggle}
      className={cn(
        "absolute inset-y-0 left-0 z-10 flex w-8 items-center justify-center rounded-l-lg text-muted-foreground hover:text-foreground max-md:w-11",
        className,
      )}
    >
      <Chevron className="size-3" aria-hidden="true" />
    </button>
  );
}

/** A known wolf with no home thread held: a non-link row in the same look as the home row. */
export function WolfHeaderRow({
  wolf,
  counts,
  menu,
  fold,
  holds = false,
  below,
  figures,
  ring,
}: {
  figures?: ReactNode;
  ring?: ReactNode;
  below?: Attention | undefined;
  holds?: boolean;
  wolf: FrameWolf;
  counts?: WolfCounts | undefined;
  menu?: WolfMenuProps | undefined;
  fold?: WolfFold | undefined;
}): ReactNode {
  const handle = useWolfHandle(menu);
  return (
    <div
      data-testid="wolf-header"
      data-wolf={wolf.name}
      aria-current={holds ? "true" : undefined}
      className={cn(
        "group/row relative mb-0.5 flex min-h-11 w-full items-center gap-2 rounded-lg py-2 pl-8 pr-3 max-md:pl-11",
        menu && "pr-9 max-md:pr-12",
        holds && "bg-accent",
      )}
    >
      {fold ? <FoldButton testid="wolf-fold" wolf={wolf.name} label={wolf.name} fold={fold} /> : null}
      <div className="flex min-w-0 grow items-center gap-2" {...handle}>
        <WolfRowBody wolf={wolf} counts={counts} below={below} figures={figures} ring={ring} />
      </div>
      {menu ? <WolfPrefsMenu {...menu} /> : null}
    </div>
  );
}

/** "Remove this thread?" The work item is not changed. */
export function RemoveThreadDialog({
  wolf,
  title,
  onCancel,
  onConfirm,
}: {
  wolf: string;
  title: string;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => pushEscLayer(() => cancel.current()), []);
  return (
    <div
      data-testid="remove-thread-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="Remove this thread?"
      data-safe-backdrop=""
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 pt-[max(1rem,var(--safe-top))] pb-[max(1rem,var(--safe-bottom))] pl-[max(1rem,var(--safe-left))] pr-[max(1rem,var(--safe-right))]"
    >
      <div className="w-full max-w-sm rounded-xl border border-border bg-card p-5 shadow-xl">
        <h2 className="text-base font-medium">Remove this thread?</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The thread is removed from {wolf} and disappears from the list. The work item {title} is not changed.
        </p>
        {error ? (
          <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            data-testid="remove-thread-cancel"
            onClick={onCancel}
            className="min-h-11 rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="remove-thread-confirm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
                setBusy(false);
              }
            }}
            className="min-h-11 rounded-md border border-red-500/60 bg-red-500/10 px-3 py-1.5 text-sm text-red-600 hover:bg-red-500/20 disabled:opacity-40 dark:text-red-400"
          >
            Remove
          </button>
        </div>
      </div>
    </div>
  );
}

/** The footer's notification opt-in. Where this device can take push it opens that Settings section; elsewhere it asks the browser for permission; once granted, the needs-you notifier raises one notification per thing waiting for the owner. Hidden when the browser blocks notifications: nothing to do there (owner rule). */
export function NotifyToggle({ onOpen }: { onOpen?: (() => void) | undefined }): ReactNode {
  const push = useFramePush().state.kind;
  const [perm, setPerm] = useState<NotificationPermission | "none">("none");
  useEffect(() => setPerm(typeof Notification === "undefined" ? "none" : Notification.permission), []);
  const look = "flex min-h-11 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors";
  if (perm !== "denied" && (push === "off" || push === "on" || push === "install"))
    return (
      <div data-testid="needs-you-notify">
        <a
          href={hashRoute("/settings", { page: "notifications" })}
          onClick={onOpen}
          data-testid="needs-you-notify-settings"
          className={`${look} hover:bg-accent hover:text-foreground`}
        >
          Notifications
        </a>
      </div>
    );
  if (perm === "none" || perm === "denied") return null;
  const on = perm === "granted";
  return (
    <div data-testid="needs-you-notify">
      <button
        type="button"
        data-testid="needs-you-notify-toggle"
        aria-pressed={on}
        disabled={perm !== "default"}
        onClick={() => void Notification.requestPermission().then(setPerm, () => undefined)}
        className={`${look} enabled:hover:bg-accent enabled:hover:text-foreground`}
      >
        {on ? "Notifications on" : "Notify me"}
      </button>
    </div>
  );
}
