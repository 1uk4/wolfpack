"use client";
// A work id as a compact chip (the short id). Hover (small delay), keyboard focus or a tap opens a card with the item's facts and an Open link.
// Ported from the old console's work-id-chip (wolfpack-written): the hover and open rules are kept; the data fetch and the router are not.
// The chip knows neither the SDK nor the Work system: the caller passes `href` (the Work manifest's `links.item(id)`) and `load` (a lookup, see
// `useWorkFacts` in shared/app). A full id that is not a work id (a branch name) renders as plain text.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "./popover";
import { isFullWorkId, shortWorkId, workIdDomain } from "./work-id";

export interface WorkFacts {
  title: string;
  kind: string;
  stage: string;
  workspace?: string;
  assignee?: string;
}

/** `null`: the hub does not know the id. A rejection means the lookup failed (offline, refused). */
export type LoadWorkFacts = (id: string) => Promise<WorkFacts | null>;

const HOVER_OPEN_MS = 250;
const HOVER_CLOSE_MS = 150;
const CHIP = "inline-flex min-h-6 items-center rounded bg-neutral-500/15 px-1.5 font-mono text-[0.85em] align-baseline";

type Opened = "hover" | "focus" | "click";
type Lookup = { state: "loading" } | { state: "ok"; facts: WorkFacts } | { state: "unknown" } | { state: "failed"; message: string };

interface ChipSource {
  href: (id: string) => string;
  load: LoadWorkFacts;
}
const ChipContext = createContext<ChipSource | null>(null);

/**
 * Supplies the link and the lookup to every chip below that has no props of its own. The app shell mounts it once (Work's `links.item`, `useWorkFacts`).
 * A chip inside a link or a button must pass `inert`: a live chip is itself a link, and a link in a link or a button is invalid.
 */
export function WorkChipProvider({ href, load, children }: ChipSource & { children: ReactNode }): ReactNode {
  const value = useMemo(() => ({ href, load }), [href, load]);
  return <ChipContext.Provider value={value}>{children}</ChipContext.Provider>;
}

/** The title of a work item through the provider's lookup (the one the chip card uses); undefined while loading, unknown, failed or with no provider. */
export function useWorkTitle(id: string | undefined, known?: string): string | undefined {
  const load = useContext(ChipContext)?.load;
  const [title, setTitle] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (known || !id || !load || !isFullWorkId(id)) return;
    let live = true;
    load(id).then(
      (f) => {
        if (live && f?.title) setTitle(f.title);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [id, known, load]);
  return known || title;
}

export interface WorkIdChipProps {
  id: string;
  /** Where Open goes. Without it the provider's `href(id)` is used. */
  href?: string;
  /** The facts lookup. Without it the provider's is used. */
  load?: LoadWorkFacts;
  /** Only the short id: no link, no card. For a chip inside a button or a link. */
  inert?: boolean;
  className?: string;
}

/** A work id as a chip. With no link or lookup (no props, no provider) or `inert` it is the plain short id. */
export function WorkIdChip({ id, href, load, inert, className }: WorkIdChipProps): ReactNode {
  const ctx = useContext(ChipContext);
  if (!isFullWorkId(id)) return <span>{id}</span>;
  const link = href ?? ctx?.href(id);
  const lookup = load ?? ctx?.load;
  if (inert || link === undefined || lookup === undefined)
    return (
      <span data-work-id={id} className={`${CHIP} ${className ?? ""}`.trim()}>
        {shortWorkId(id)}
      </span>
    );
  return <LiveChip id={id} href={link} load={lookup} className={className} />;
}

function LiveChip({ id, href, load, className }: { id: string; href: string; load: LoadWorkFacts; className?: string }): ReactNode {
  const [open, setOpen] = useState(false);
  const how = useRef<Opened>("hover");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [lookup, setLookup] = useState<Lookup>({ state: "loading" });
  const loadRef = useRef(load);
  loadRef.current = load;

  const show = useCallback((by: Opened) => {
    clearTimeout(timer.current);
    const rank: Record<Opened, number> = { hover: 0, focus: 1, click: 2 };
    setOpen((was) => {
      if (!was || rank[by] > rank[how.current]) how.current = by;
      return true;
    });
  }, []);
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setOpen(false);
  }, []);
  const later = useCallback(
    (next: boolean, ms: number) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        if (next) show("hover");
        else if (how.current === "hover") setOpen(false);
      }, ms);
    },
    [show],
  );
  useEffect(() => () => clearTimeout(timer.current), []);

  // Lazy: the first open asks, a retry opens it again.
  useEffect(() => {
    if (!open) return;
    let live = true;
    setLookup({ state: "loading" });
    loadRef.current(id).then(
      (facts) => {
        if (live) setLookup(facts ? { state: "ok", facts } : { state: "unknown" });
      },
      (e: unknown) => {
        if (live) setLookup({ state: "failed", message: e instanceof Error ? e.message : "Could not look this up." });
      },
    );
    return () => {
      live = false;
    };
  }, [open, id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, hide]);

  // Touch has no mouse-leave: a tap that lands outside the chip closes the card.
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      const t = e.target as Node | null;
      if (!wrap.current?.contains(t) && !card.current?.contains(t)) hide();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, hide]);

  const card = useRef<HTMLDivElement>(null);

  // The card is portalled (above later siblings, outside clipped parents), so hover and blur on it are wired by hand.
  return (
    <Popover open={open}>
      <PopoverAnchor asChild>
        <span
          ref={wrap}
          className="relative inline-block"
          onMouseEnter={() => later(true, HOVER_OPEN_MS)}
          onMouseLeave={() => later(false, HOVER_CLOSE_MS)}
          onBlur={(e) => {
            const to = e.relatedTarget as Node | null;
            if (how.current !== "click" && !e.currentTarget.contains(to) && !card.current?.contains(to)) setOpen(false);
          }}
        >
          <a
            href={href}
            data-work-id={id}
            aria-expanded={open}
            className={`${CHIP} hit-area hover:bg-neutral-500/25 ${className ?? ""}`.trim()}
            onFocus={() => show("focus")}
            onClick={(e) => {
              // The first tap opens the card; the Open link in it (or a second tap) goes to the item.
              if (!open || how.current !== "click") {
                e.preventDefault();
                show("click");
              }
            }}
          >
            {shortWorkId(id)}
          </a>
        </span>
      </PopoverAnchor>
      <PopoverContent
        ref={card}
        aria-label={`Work item ${id}`}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onEscapeKeyDown={hide}
        onPointerDownOutside={(e) => e.preventDefault()}
        onFocusOutside={(e) => e.preventDefault()}
        onMouseEnter={() => later(true, 0)}
        onMouseLeave={() => later(false, HOVER_CLOSE_MS)}
        className="flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-2 overflow-visible border-neutral-500/30 bg-white p-3 text-sm text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100"
      >
        <Card id={id} lookup={lookup} href={href} />
      </PopoverContent>
    </Popover>
  );
}

function Card({ id, lookup, href }: { id: string; lookup: Lookup; href: string }): ReactNode {
  if (lookup.state === "loading") return <span className="text-neutral-500">Loading…</span>;
  if (lookup.state === "unknown")
    return (
      <span className="text-neutral-500">
        Unknown item <code className="font-mono">{id}</code>
      </span>
    );
  if (lookup.state === "failed") return <span className="text-neutral-500">Could not look this up: {lookup.message}</span>;
  const f = lookup.facts;
  const fact = (label: string, value: string | undefined): ReactNode =>
    value ? (
      <span data-fact={label}>
        <span className="text-neutral-500">{label} </span>
        {value}
      </span>
    ) : null;
  return (
    <>
      <span className="block font-medium leading-snug">{f.title}</span>
      <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
        {fact("kind", f.kind)}
        {fact("stage", f.stage.replace(/_/g, " "))}
        {fact("workspace", f.workspace ?? workIdDomain(id))}
        {fact("assignee", f.assignee)}
      </span>
      <a href={href} className="inline-flex min-h-11 items-center justify-center rounded-md border border-neutral-500/30 px-3 text-sm hover:bg-neutral-500/10">
        Open
      </a>
    </>
  );
}
