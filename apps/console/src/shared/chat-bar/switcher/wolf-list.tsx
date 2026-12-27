"use client";

/**
 * The switcher panel's top row: every non-librarian wolf with its presence, scrolling sideways, the selected one marked and in view.
 * A pick lists that wolf's threads (`onSelect`); in visualization mode (`goHome`) there are no thread rows, so it goes to the home thread.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { attachable, type AttachedRef } from "../../thread/chat-bar";
import { threadSlug } from "../../thread/thread-adapter";
import { cn } from "../../ui/cn";
import { useAttachedThread } from "../attached-thread";
import { WolfAvatar } from "../bar-head";

type Props = {
  /** Wolf names in the order taken when the panel opened; wolves that appeared since go at the end. */
  order: readonly string[];
  selected: string;
} & (
  | { goHome?: false; onSelect: (wolf: string) => void; onPick?: never }
  /** `onPick` undefined: switching is not possible right now (a send is in flight), so the items are disabled. */
  | { goHome: true; onPick: ((ref: AttachedRef) => void) | undefined; onSelect?: never }
);

export function WolfList({ order, selected, goHome, onSelect, onPick }: Props): ReactNode {
  const api = useAttachedThread()!;
  const row = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  }, []);
  useEffect(measure);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    el.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "center" });
    measure();
    // A plain mouse wheel scrolls the row; at either end it scrolls the panel as usual. Not passive, so it can be cancelled.
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return; // Ctrl+wheel zooms
      const before = el.scrollLeft;
      el.scrollLeft += e.deltaY;
      if (el.scrollLeft !== before) e.preventDefault();
    };
    el.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("resize", measure);
    return () => {
      el.removeEventListener("wheel", wheel);
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  const rank = (name: string) => (order.indexOf(name) + 1 || order.length + 1) - 1;
  const items = api.wolves
    .filter((w) => !w.librarian)
    .sort((a, b) => rank(a.name) - rank(b.name))
    .map((w) => {
      const home = api.threads[w.name]?.find((t) => t.kind === "home" && attachable(t));
      return { name: w.name, online: (w.status ?? "online") !== "offline", home, disabled: !!goHome && (!home || !onPick) };
    });
  const tabbable = items.some((w) => w.name === selected) ? selected : items[0]?.name;

  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const chips = Array.from(row.current?.querySelectorAll<HTMLElement>('[data-testid="wolf-chip"]:not([disabled])') ?? []);
    const i = chips.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: chips.length - 1 }[e.key];
    if (to === undefined || !chips.length) return;
    e.preventDefault();
    const next = chips[(to + chips.length) % chips.length]!;
    next.focus();
    next.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    // Visualization mode: moving must not leave the page; Enter or a click picks.
    onSelect?.(next.getAttribute("data-wolf")!);
  };

  const fade = "pointer-events-none absolute inset-y-0 w-8 from-card to-transparent";
  return (
    <div className="relative min-w-0">
      {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- the focusable items are the options; their keys bubble here */}
      <div
        ref={row}
        role="listbox"
        aria-label="Wolves"
        aria-orientation="horizontal"
        data-testid="wolf-list"
        onKeyDown={key}
        onScroll={measure}
        className="flex gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {items.map((w) => (
          <button
            key={w.name}
            type="button"
            role="option"
            data-testid="wolf-chip"
            data-wolf={w.name}
            aria-selected={w.name === selected}
            tabIndex={w.name === tabbable ? 0 : -1}
            disabled={w.disabled}
            title={goHome ? `${w.name}: go to home thread` : `${w.name}: show threads`}
            onClick={() => {
              if (!goHome) return onSelect!(w.name);
              if (w.home) onPick?.({ wolf: w.name, threadId: w.home.id, slug: threadSlug(w.name, w.home.id) });
            }}
            className={cn(
              "flex h-(--control-h) shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 font-prose text-sm hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none disabled:opacity-60 max-md:min-h-11",
              w.name === selected && "bg-accent font-semibold",
            )}
          >
            <WolfAvatar wolf={w.name} online={w.online} />
            <span>{w.name}</span>
            {!w.online && <em className="text-xs font-normal text-muted-foreground not-italic">offline</em>}
          </button>
        ))}
      </div>
      {more.left && <span aria-hidden className={cn(fade, "left-0 bg-linear-to-r")} />}
      {more.right && <span aria-hidden className={cn(fade, "right-0 bg-linear-to-l")} />}
    </div>
  );
}
