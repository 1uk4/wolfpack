"use client";

/**
 * The context tree (work-wolfpack-ftBY9Qv): the owner's context switcher, INSIDE the chat bar. Opened by a wolf's den button or the bar header's wolf
 * name, it is the top section of the bar's own card (same border, same width): the height animates open (reduced motion: instantly), capped at about
 * 50vh, scrolling inside. It replaces both the old Switcher popover and the den popover sheet, there is no floating element.
 *
 * Hierarchy: a wolf chooser (each wolf's mark in its colour, name, presence; the attached wolf is chosen first) > the chosen wolf's threads in the
 * sidebar's look (home first with the wolf row, then feature threads with the wolf mark/shimmer, then its subagents nested and compact; a count badge
 * for the cards waiting in it; the attached thread highlighted) > the waiting cards (card icon, headline, Answer).
 * A thread row attaches the chat to it and collapses the tree; its eye and open-page icon buttons (hover or focus, always on the phone) open that
 * thread's visualizations or its page. The model is `buildDenSheet` in src/core/thread/den-strip.ts.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { EyeIcon, MessageCircleQuestionIcon } from "lucide-react";
import { useAttachedThread } from "./attached-thread";
import { useLayoutOptional } from "../panes/pane-context";
import { WorkingShimmer } from "../ui/working-shimmer";
import { SubagentRow, wolfHex } from "../shell/sidebar-parts";
import { Hint } from "../ui/hint";
import { useFrameBadges } from "./frame-badges";
import { cn } from "../ui/cn";
import { WolfAvatar } from "./bar-head";
import { buildDenSheet, buildDenStrip } from "../thread/den-strip";
import { inFrozenOrder, switcherOrder } from "../thread/chat-bar";
import type { DenRow, DenSheetThread } from "../thread/den-strip";
import type { NeedsYouItem } from "../thread/needs-you";

interface Props {
  wolf: string;
  /** The pending cards (the strip fetches them). */
  items: NeedsYouItem[];
  phone?: boolean;
  onClose: () => void;
  /** Leave for a thread's page (waits for a running dictation first); `viz` turns its visualization mode on. */
  onLeave: (wolf: string, threadId: string, viz: boolean) => void;
}

export function ContextTree({ wolf: attachedWolf, items, phone = false, onClose, onLeave }: Props) {
  const api = useAttachedThread()!;
  const value = useLayoutOptional();
  /** A card whose thread cannot hold the chat opens in a pane beside the focused one. */
  const openRoute = (href: string) => void (value && value.ctl.openInOther(value.layout.focus, href));
  const ref = useRef<HTMLDivElement | null>(null);
  const wolf = attachedWolf; // only the selected wolf's threads list; the other wolves are chips in the name row
  // The order is frozen while the tree is open (nothing jumps under the pointer); statuses and counts stay live, the next open re-sorts.
  const [frozen] = useState(() => switcherOrder(api.groups));
  const groups = useMemo(() => inFrozenOrder(api.groups, frozen), [api.groups, frozen]);
  const strip = useMemo(() => buildDenStrip(api.wolves, api.threads, items, null, wolf), [api.wolves, api.threads, items, wolf]);
  const picked = api.wolves.find((w) => w.name === wolf);
  const subagents = (api.threads[wolf] ?? []).filter((x) => x.parentThreadId && x.kind === "subagent" && !x.closed);
  const item = strip.find((s) => s.wolf === wolf) ?? null;
  const sheet = item
    ? buildDenSheet(
        item,
        groups.find((g) => g.wolf === wolf),
        api.attached,
      )
    : null;

  useEffect(() => {
    const key = (e: KeyboardEvent) => void (e.key === "Escape" && !e.defaultPrevented && onClose());
    const down = (e: Event) => {
      const t = e.target as Element | null;
      if (!t || ref.current?.contains(t)) return;
      // The bar header's wolf name toggles the tree itself.
      if (t.closest?.('[data-testid="chat-bar-chip"], [data-testid="chat-bar-swap"]')) return;
      onClose();
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", down);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", down);
    };
  }, [onClose]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus({ preventScroll: true });
  }, []);
  if (!sheet) return null;

  const attach = (threadId: string) => {
    api.attach({ wolf, threadId });
    onClose();
  };
  /** Whether the thread that raised the card can hold the chat (home / feature, not a subagent). */
  const attachableRow = (row: DenRow) => {
    const t = api.threads[row.wolf]?.find((x) => x.id === row.threadId);
    return !!t && (t.kind === "home" || t.kind === "feature") && !t.parentThreadId;
  };
  const answer = (row: DenRow) => {
    if (attachableRow(row)) attach(row.threadId);
    else {
      onClose();
      openRoute(row.href);
    }
  };
  const card = (row: DenRow, title?: boolean) => (
    <div key={`${row.threadId}:${row.callId}`} data-testid="den-row" className="flex items-center gap-1.5 py-0.5 pl-2">
      <MessageCircleQuestionIcon aria-hidden className="size-3.5 shrink-0 text-status-attention" />
      <a
        href={row.href}
        onClick={(e) => {
          e.preventDefault();
          // Opening a card's page also swaps the chat to the thread that raised it.
          if (attachableRow(row)) api.attach({ wolf: row.wolf, threadId: row.threadId });
          onClose();
          openRoute(row.href);
        }}
        className="flex min-w-0 flex-1 flex-col rounded-md px-1 py-0.5 hover:bg-accent max-md:min-h-11 max-md:justify-center"
      >
        {title && <span className="truncate font-ui text-xs font-medium">{row.title}</span>}
        <span className="line-clamp-2 font-ui text-xs text-muted-foreground">{row.summary}</span>
      </a>
      <button
        type="button"
        aria-label={`Answer ${row.title}`}
        onClick={() => answer(row)}
        className="shrink-0 rounded-md px-2 py-1 font-ui text-xs text-status-attention hover:bg-accent max-md:min-h-11"
      >
        Answer
      </button>
    </div>
  );
  return (
    <>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- container handles bubbled keys/clicks for its focusable children */}
      <div
        ref={ref}
        role="dialog"
        aria-label={`${wolf}: switch thread`}
        id="den-sheet-panel"
        data-testid="den-sheet"
        data-layout="menu"
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          const list = Array.from(ref.current?.querySelectorAll<HTMLElement>('[data-testid="den-thread"]') ?? []);
          const i = list.indexOf(document.activeElement as HTMLElement);
          list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
        }}
        className={cn(
          "max-h-vp-50 shrink-0 overflow-y-auto overflow-x-hidden rounded-2xl border bg-card p-1.5 shadow-lg outline-none",
          phone ? "mt-2 mb-0" : "mb-2",
        )}
      >
        <div className="px-0">
          {sheet.threads.length === 0 && sheet.other.length === 0 && <p className="py-1 text-xs text-muted-foreground">No threads yet.</p>}
          {sheet.threads.map((t, i) => (
            <ThreadNode
              key={t.threadId}
              wolf={wolf}
              hex={wolfHex(picked?.color)}
              divider={i > 0 && sheet.threads[i - 1]!.kind === "home" && t.kind !== "home"}
              t={t}
              online={sheet.online}
              onAttach={() => attach(t.threadId)}
              onLeave={(viz) => onLeave(wolf, t.threadId, viz)}
            >
              {t.rows.length > 0 && <div className="ml-6">{t.rows.map((r) => card(r))}</div>}
            </ThreadNode>
          ))}
          {subagents.map((x) => (
            <SubagentRow
              key={x.id}
              t={x}
              route={`/threads?id=${encodeURIComponent(x.id)}`}
              active={false}
              dot={wolfHex(picked?.color)}
              wolf={picked}
              go={(route) => openRoute(route)}
              afterOpen={onClose}
              testid="den-subagent"
            />
          ))}
          {sheet.other.length > 0 && (
            <div data-testid="den-other" className="ml-0">
              {sheet.other.map((r) => card(r, true))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** One thread row (the mock-up's .it): home first as the wolf's single row (avatar with status dot, name; muted offline only when offline); "N waiting" in the warn colour; the eye opens the thread's visualizations. Its cards nest under it. */
function ThreadNode({
  wolf,
  hex,
  divider,
  t,
  online,
  onAttach,
  onLeave,
  children,
}: {
  wolf: string;
  hex: string | undefined;
  divider: boolean;
  t: DenSheetThread;
  online: boolean;
  onAttach: () => void;
  onLeave: (viz: boolean) => void;
  children?: React.ReactNode;
}) {
  const frames = useFrameBadges(wolf, t.threadId);
  const home = t.kind === "home";
  const iconBtn =
    "relative flex size-7 shrink-0 items-center justify-center gap-0.5 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:opacity-100 disabled:opacity-40 max-md:before:absolute max-md:before:-inset-2 max-md:before:content-[''] md:opacity-0 md:group-hover/row:opacity-100 md:disabled:group-hover/row:opacity-40";
  return (
    <div data-testid="den-thread-group">
      {divider && <div data-testid="den-divider" role="separator" className="mx-2 my-1 h-px bg-border" />}
      <div className={cn("group/row flex h-(--control-h) items-center gap-1 rounded-md pr-1 hover:bg-accent/60", t.current && "bg-accent")}>
        <button
          type="button"
          data-testid="den-thread"
          data-thread={t.threadId}
          data-kind={t.kind}
          data-status={t.status}
          data-needs-you={t.needsYou > 0 ? t.needsYou : undefined}
          aria-current={t.current ? "true" : undefined}
          onClick={onAttach}
          className={cn(
            "flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-left font-prose text-sm focus-visible:bg-accent focus-visible:outline-none",
            home && "font-semibold",
          )}
        >
          {home && <WolfAvatar wolf={wolf} online={online} />}
          <span className="min-w-0 truncate">{home ? wolf : t.title}</span>
          {home && !online && <em className="shrink-0 text-xs font-normal text-muted-foreground not-italic">offline</em>}
          <span className="flex-1" />
          {!home && t.status === "busy" && (
            <span className="shrink-0">
              <WorkingShimmer size="inline" working color={hex ?? "currentColor"} />
            </span>
          )}
          {t.needsYou > 0 && (
            <b data-testid="den-thread-count" className="shrink-0 text-xs font-normal text-status-attention">
              {t.needsYou} waiting
            </b>
          )}
        </button>
        <Hint label="Open visualizations of this thread">
          <button
            type="button"
            data-testid="den-thread-viz"
            aria-label={`Open visualizations of ${t.title}`}
            disabled={frames.length === 0}
            onClick={() => onLeave(true)}
            className={iconBtn}
          >
            <EyeIcon aria-hidden className="size-4" />
          </button>
        </Hint>
      </div>
      {children}
    </div>
  );
}
