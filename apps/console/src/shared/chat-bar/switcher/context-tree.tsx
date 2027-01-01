"use client";

/**
 * The context tree (work-wolfpack-ftBY9Qv): the owner's context switcher, INSIDE the chat bar. Opened by a wolf's den button or the bar header's wolf
 * name, it is the top section of the bar's own card (same border, same width): the height animates open (reduced motion: instantly), capped at about
 * 50vh, scrolling inside. It replaces both the old Switcher popover and the den popover sheet, there is no floating element.
 *
 * Hierarchy: a horizontal row of wolves, most recently active first (the attached wolf is selected first; picking one only lists it) > the selected wolf's threads in the
 * sidebar's look (home first with the wolf row, then feature threads with the wolf mark/shimmer, each with its subagents compact under it; a count badge
 * for the cards waiting in it; the attached thread highlighted) > the waiting cards (card icon, headline, Answer).
 * A thread row attaches the chat to it and collapses the tree; its eye and open-page icon buttons (hover or focus, always on the phone) open that
 * thread's visualizations or its page. The model is `buildDenSheet` in src/core/thread/den-strip.ts.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { EyeIcon, MessageCircleQuestionIcon, RepeatIcon } from "lucide-react";
import { useAttachedThread } from "../attached-thread";
import { useLayoutOptional } from "../../panes/pane-context";
import { WorkingShimmer } from "../../ui/working-shimmer";
import { SubagentRow } from "../../shell/sidebar/helper-row";
import { wolfHex } from "../../shell/sidebar-parts";
import { Hint } from "../../ui/hint";
import { useFrameBadges } from "../frame-badges";
import { cn } from "../../ui/cn";
import { WolfAvatar } from "../bar-head";
import { WolfList } from "./wolf-list";
import { LoopList } from "./loop-list";
import type { MenuLoops } from "./menu-data";
import { Tabs } from "../../ui/tabs";
import { goTo } from "../../shell/route-seam";
import { isLoopRunId } from "../../thread/loop-run";
import { buildDenSheet, buildDenStrip } from "../../thread/den-strip";
import { threadSlug } from "../../thread/thread-adapter";
import { inFrozenOrder, switcherOrder, wolvesByActivity } from "../../thread/chat-bar";
import type { DenRow, DenSheetThread } from "../../thread/den-strip";
import type { NeedsYouItem } from "../../thread/needs-you";
import type { AttachedRef } from "../../thread/chat-bar";

interface Props {
  wolf: string;
  /** The pending cards (the strip fetches them). */
  items: NeedsYouItem[];
  loops?: MenuLoops | undefined;
  phone?: boolean;
  onClose: () => void;
  /** Attach the chat (after a running dictation has landed); absent while switching is not possible. */
  onAttach?: (ref: AttachedRef) => Promise<void>;
  /** Visualization mode: the wolves only, no thread rows. */
  wolvesOnly?: boolean;
  /** Leave for a thread's page (waits for a running dictation first); `viz` turns its visualization mode on. */
  onLeave: (wolf: string, threadId: string, viz: boolean) => void;
}

export function ContextTree({ wolf: attachedWolf, items, phone = false, onClose, onLeave, onAttach, wolvesOnly = false, loops }: Props) {
  const api = useAttachedThread()!;
  const value = useLayoutOptional();
  /** A card whose thread cannot hold the chat opens in a pane beside the focused one. */
  const openRoute = (href: string) => void (value && value.ctl.openInOther(value.layout.focus, href));
  const ref = useRef<HTMLDivElement | null>(null);
  const [browsed, setWolf] = useState(attachedWolf); // whose threads list below; selecting does not move the chat
  const wolf = api.wolves.some((w) => w.name === browsed) ? browsed : attachedWolf; // a browsed wolf can leave the roster while the tree is open
  const [wolfOrder] = useState(() => wolvesByActivity(api.wolves, api.threads));
  // The order is frozen while the tree is open (nothing jumps under the pointer); statuses and counts stay live, the next open re-sorts.
  const [frozen] = useState(() => switcherOrder(api.groups));
  const groups = useMemo(() => inFrozenOrder(api.groups, frozen), [api.groups, frozen]);
  const strip = useMemo(() => buildDenStrip(api.wolves, api.threads, items, null, wolf), [api.wolves, api.threads, items, wolf]);
  const picked = api.wolves.find((w) => w.name === wolf);
  const subagents = (api.threads[wolf] ?? []).filter((x) => x.parentThreadId && x.kind === "subagent" && !x.closed && x.state !== "failed");
  const item = strip.find((s) => s.wolf === wolf) ?? null;
  const sheet = item
    ? buildDenSheet(
        item,
        groups.find((g) => g.wolf === wolf),
        api.attached,
      )
    : null;
  const slug = (id: string) => threadSlug(wolf, id);
  const listed = new Set(sheet?.threads.map((t) => slug(t.threadId)));
  const orphans = subagents.filter((x) => !listed.has(slug(x.parentThreadId!)));
  const panelId = useId();
  const [pickedTab, setTab] = useState<string | null>(null);
  const wolfLoops = loops?.items.filter((l) => l.wolf === wolf) ?? [];
  const tabbed = wolfLoops.length > 0;
  const onRun = wolf === attachedWolf && isLoopRunId(api.attached?.threadId ?? "");
  const tab = tabbed ? (pickedTab ?? (onRun ? "loops" : "threads")) : "threads";
  const waiting = wolfLoops.filter((l) => l.waiting).length;
  const openRows = () =>
    Array.from(ref.current?.querySelectorAll<HTMLElement>('[data-testid="den-thread"]:not([disabled]), [data-testid="den-subagent"]') ?? []).filter(
      (e) => !e.closest("[data-off]"),
    );
  const openTab = () => ref.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');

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
    const current = openRows().find((e) => e.getAttribute("aria-current") === "true");
    (current ?? ref.current?.querySelector<HTMLElement>('[data-testid="wolf-chip"][aria-selected="true"]'))?.focus({ preventScroll: true });
  }, []);
  if (!sheet) return null;

  const attach =
    onAttach &&
    ((threadId: string, of = wolf) => {
      onClose();
      return onAttach({ wolf: of, threadId, slug: threadSlug(of, threadId) });
    });
  /** Whether the thread that raised the card can hold the chat (home / feature, not a subagent). */
  const attachableRow = (row: DenRow) => {
    const t = api.threads[row.wolf]?.find((x) => x.id === row.threadId);
    return !!t && (t.kind === "home" || t.kind === "feature") && !t.parentThreadId;
  };
  const answer = (row: DenRow) => {
    if (attachableRow(row)) void attach?.(row.threadId, row.wolf);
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
        aria-disabled={!attach}
        onClick={(e) => {
          e.preventDefault();
          if (!attach) return;
          // Opening a card's page also swaps the chat to the thread that raised it; the page opens after, so dictated words land first.
          if (attachableRow(row)) return void attach(row.threadId, row.wolf).then(() => openRoute(row.href));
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
        disabled={!attach}
        onClick={() => answer(row)}
        className="disabled:opacity-60 shrink-0 rounded-md px-2 py-1 font-ui text-xs text-status-attention hover:bg-accent max-md:min-h-11"
      >
        Answer
      </button>
    </div>
  );
  const helperRow = (x: (typeof subagents)[number], indent: string | null) => (
    <SubagentRow
      key={x.id}
      t={x}
      route={`/threads?id=${encodeURIComponent(x.id)}`}
      active={false}
      indent={indent}
      dot={wolfHex(picked?.color)}
      wolf={picked}
      afterOpen={onClose}
      testid="den-subagent"
    />
  );
  const threadList = (
    <>
      {sheet.threads.length === 0 && sheet.other.length === 0 && <p className="py-1 text-xs text-muted-foreground">No threads yet.</p>}
      {sheet.threads.map((t, i) => (
        <ThreadNode
          key={t.threadId}
          wolf={wolf}
          hex={wolfHex(picked?.color)}
          divider={i > 0 && sheet.threads[i - 1]!.kind === "home" && t.kind !== "home"}
          t={t}
          online={sheet.online}
          onAttach={attach && (() => void attach(t.threadId))}
          onLeave={(viz) => onLeave(wolf, t.threadId, viz)}
        >
          {t.rows.length > 0 && <div className="ml-6">{t.rows.map((r) => card(r))}</div>}
          {subagents.filter((x) => slug(x.parentThreadId!) === slug(t.threadId)).map((x) => helperRow(x, "1.25rem"))}
        </ThreadNode>
      ))}
      {orphans.map((x) => helperRow(x, null))}
      {sheet.other.length > 0 && (
        <div data-testid="den-other" className="ml-0">
          {sheet.other.map((r) => card(r, true))}
        </div>
      )}
    </>
  );
  return (
    <>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- container handles bubbled keys/clicks for its focusable children */}
      <div
        ref={ref}
        role="dialog"
        aria-label={`${wolf}: switch wolf or thread`}
        id="den-sheet-panel"
        data-testid="den-sheet"
        data-layout="menu"
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          const at = document.activeElement as HTMLElement | null;
          const down = e.key === "ArrowDown";
          const rows = openRows();
          const i = rows.indexOf(at!);
          const chip = () => ref.current?.querySelector<HTMLElement>('[data-testid="wolf-chip"][aria-selected="true"]');
          if (at?.getAttribute("data-testid") === "wolf-chip") {
            if (down) (openTab() ?? rows[0])?.focus();
          } else if (at?.getAttribute("role") === "tab") (down ? rows[0] : chip())?.focus();
          else if (!down && i <= 0) (openTab() ?? chip())?.focus();
          else rows[Math.min(i + (down ? 1 : -1), rows.length - 1)]?.focus();
        }}
        className={cn(
          "max-h-vp-50 shrink-0 overflow-y-auto overflow-x-hidden rounded-2xl border bg-card p-1.5 shadow-lg outline-none",
          phone ? "mt-2 mb-0" : "mb-2",
        )}
      >
        <WolfList
          order={wolfOrder}
          selected={wolf}
          {...(wolvesOnly
            ? {
                goHome: true as const,
                onPick:
                  onAttach &&
                  ((to: AttachedRef) => {
                    void onAttach(to);
                    onClose();
                  }),
              }
            : { onSelect: setWolf })}
        />
        {!wolvesOnly && (
          <div data-testid="den-threads" className="mt-1 border-t pt-1">
            {!tabbed && threadList}
            {!tabbed && loops?.failed && (
              <p data-testid="den-loops-error" className="flex items-center gap-2 px-2.5 text-xs text-muted-foreground">
                Couldn't load loops.
                <button type="button" onClick={loops.retry} className="min-h-(--control-h) rounded-md px-2 hover:bg-accent max-md:min-h-11">
                  Retry
                </button>
              </p>
            )}
            {tabbed && (
              <>
                <Tabs
                  label="Thread kind"
                  variant="segmented"
                  className="mb-1"
                  value={tab}
                  onChange={setTab}
                  items={[
                    { id: "threads", label: "Threads", controls: `${panelId}threads` },
                    {
                      id: "loops",
                      controls: `${panelId}loops`,
                      label: (
                        <span className="inline-flex items-center gap-1.5">
                          <RepeatIcon aria-hidden className="size-3.5" />
                          Loops
                          {waiting > 0 && (
                            <>
                              <span aria-hidden className="min-w-4.5 rounded-full bg-status-attention/20 px-1 text-xs font-semibold text-status-attention">
                                {waiting}
                              </span>
                              <span className="sr-only">, {waiting} waiting</span>
                            </>
                          )}
                        </span>
                      ),
                    },
                  ]}
                />
                <div className="grid grid-cols-[minmax(0,1fr)]">
                  {["threads", "loops"].map((id) => (
                    <div
                      key={id}
                      id={`${panelId}${id}`}
                      role="tabpanel"
                      aria-label={id === "loops" ? "Loops" : "Threads"}
                      data-off={tab === id ? undefined : ""}
                      inert={tab !== id}
                      className={cn("min-w-0 [grid-area:1/1]", tab !== id && "invisible")}
                    >
                      {id === "threads" ? (
                        threadList
                      ) : (
                        <LoopList
                          wolfLoops={wolfLoops}
                          loops={loops!}
                          hex={wolfHex(picked?.color)}
                          onAttach={attach && ((threadId) => void attach(threadId))}
                          onPage={() => {
                            onClose();
                            goTo("#/loops");
                          }}
                        />
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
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
  onAttach: (() => void) | undefined;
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
      <div className={cn("group/row flex h-(--control-h) items-center max-md:h-11 gap-1 rounded-md pr-1 hover:bg-accent/60", t.current && "bg-accent")}>
        <button
          type="button"
          data-testid="den-thread"
          data-thread={t.threadId}
          data-kind={t.kind}
          data-status={t.status}
          data-needs-you={t.needsYou > 0 ? t.needsYou : undefined}
          aria-current={t.current ? "true" : undefined}
          disabled={!onAttach}
          onClick={onAttach}
          className={cn(
            "flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-left font-prose text-sm focus-visible:bg-accent focus-visible:outline-none disabled:opacity-60",
            home && "font-semibold",
          )}
        >
          {home && <WolfAvatar wolf={wolf} online={online} />}
          <span className="min-w-0 truncate">{home ? wolf : t.title}</span>
          {home && !online && <em className="shrink-0 text-xs font-normal text-muted-foreground not-italic">offline</em>}
          <span className="flex-1" />
          {t.status === "busy" && (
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
