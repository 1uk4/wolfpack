"use client";

/**
 * The floating stack of "Queued" rows above the chat bar (design: docs/design/chat-bar-mockup.html, states e and f).
 * One row per submit the wolf has not taken yet, oldest first; three show, the rest sit behind "+N more". A row the wolf took
 * fades and slides up for a moment (the Motion setting shortens that to nothing) and goes. Withdraw / edit buttons render only
 * when their handler is given: hover-revealed on desktop, always visible on the phone.
 */
import { useEffect, useState } from "react";
import { ClockIcon, PencilIcon, XIcon } from "lucide-react";
import type { QueuedRow } from "../../systems/thread/model/session";
import { motionEnabled } from "../ui/motion-flag";
import { cn } from "../ui/cn";

const MAX_VISIBLE = 3;
/** How long a taken row lingers while it fades out. */
const LEAVE_MS = 150;

const labelOf = (r: QueuedRow): string => (r.kind === "answers" ? `${r.text} · ${r.pages ?? 0} ${r.pages === 1 ? "page" : "pages"}` : r.text);

export interface QueuedStackProps {
  rows: QueuedRow[];
  /** Withdraw a row: the button shows only when given. */
  onRemove?: (id: string) => void;
  /** Edit a row: the button shows only when given. */
  onEdit?: (id: string) => void;
  className?: string;
}

// One slot width for every row (two 24px buttons on desktop, two 32px on the phone), so the "Queued" labels line up whether or not a row has actions.
export const ACTION_SLOT = "w-12 max-md:w-16";

export function QueuedStack({ rows, onRemove, onEdit, className }: QueuedStackProps) {
  const [expanded, setExpanded] = useState(false);
  // Exit: a row that left `rows` stays mounted (same element, so its class change transitions) as "leaving" until LEAVE_MS passes.
  // State, not refs: the previous rows are compared during render (React's derived-state pattern), so StrictMode double renders are harmless.
  const [prev, setPrev] = useState(rows);
  const [leaving, setLeaving] = useState<Array<{ row: QueuedRow; at: number }>>([]);
  const motion = motionEnabled();
  if (prev !== rows) {
    setPrev(rows);
    const live = new Set(rows.map((r) => r.id));
    const shown = expanded ? prev.length : MAX_VISIBLE;
    const gone = motion
      ? prev.map((row, at) => ({ row, at })).filter((x) => x.at < shown && !live.has(x.row.id) && !leaving.some((l) => l.row.id === x.row.id))
      : [];
    // A reused id that is live again drops its leaving copy, so it animates again the next time it goes.
    const kept = leaving.filter((l) => !live.has(l.row.id) && motion);
    if (gone.length > 0 || kept.length !== leaving.length) setLeaving([...kept, ...gone]);
  }
  useEffect(() => {
    if (leaving.length === 0) return;
    const t = setTimeout(() => setLeaving([]), LEAVE_MS);
    return () => clearTimeout(t);
  }, [leaving]);

  if (rows.length + leaving.length === 0) return null;
  const visible = expanded ? rows : rows.slice(0, MAX_VISIBLE);
  const hidden = rows.length - visible.length;
  // Draw order: a leaving row fades where it was.
  const drawn = visible.map((r) => ({ r, out: false }));
  for (const l of [...leaving].sort((a, b) => a.at - b.at)) drawn.splice(Math.min(l.at, drawn.length), 0, { r: l.row, out: true });
  const actionClass =
    "flex size-6 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground max-md:relative max-md:size-8 max-md:before:absolute max-md:before:-inset-1.5 max-md:before:content-[''] pointer-coarse:relative pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']"; // touch: 44px hit area
  const draw = (r: QueuedRow, out: boolean) => (
    <div
      key={r.id}
      data-testid="queued-row"
      data-leaving={out ? "true" : undefined}
      className={cn(
        "group flex h-7.5 items-center gap-2 rounded-md bg-(color:--queued-row) pr-1 pl-2.5 font-ui text-sm text-muted-foreground max-md:h-9",
        "transition-[opacity,transform] duration-(--motion-fast)",
        out && "-translate-y-1 opacity-0",
      )}
    >
      <ClockIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{labelOf(r)}</span>
      <span className="shrink-0 text-xs">Queued</span>
      <span
        aria-hidden={!(r.removable && (onEdit || onRemove)) || undefined}
        className={cn(
          "flex shrink-0 justify-end opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100",
          ACTION_SLOT,
        )}
      >
        {onEdit && r.removable && (
          <button type="button" aria-label="Edit queued message" title="Edit (put back in the field)" onClick={() => onEdit(r.id)} className={actionClass}>
            <PencilIcon aria-hidden className="size-3.5" />
          </button>
        )}
        {onRemove && r.removable && (
          <button type="button" aria-label="Remove queued message" title="Remove" onClick={() => onRemove(r.id)} className={actionClass}>
            <XIcon aria-hidden className="size-3.5" />
          </button>
        )}
      </span>
    </div>
  );
  return (
    <div data-testid="queued-stack" className={cn("mb-1.5 flex flex-col gap-1 rounded-2xl border bg-card p-1.5 shadow-lg", className)}>
      {drawn.map(({ r, out }) => draw(r, out))}
      {hidden > 0 && (
        <button
          type="button"
          data-testid="queued-more"
          onClick={() => setExpanded(true)}
          className="px-3 text-left font-ui text-xs text-muted-foreground hover:text-foreground"
        >
          +{hidden} more
        </button>
      )}
    </div>
  );
}
