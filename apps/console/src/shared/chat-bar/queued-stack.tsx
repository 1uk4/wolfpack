"use client";

/**
 * The floating stack of "Queued" rows above the chat bar (design: docs/design/chat-bar-mockup.html, states e and f).
 * One row per submit the wolf has not taken yet, oldest first; three show, the rest sit behind "+N more". A row the wolf took
 * fades and slides up for a moment (the Motion setting shortens that to nothing) and goes. Withdraw / edit buttons render only
 * when their handler is given: hover-revealed on desktop, always visible on the phone.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ClockIcon, FileIcon, HandshakeIcon, ImageIcon, PencilIcon, XIcon } from "lucide-react";
import type { Attachment } from "@wolfpack/protocol";
import { localBlob } from "../../systems/thread/model/attachments";
import { useBlobUrl } from "../../systems/thread/views/use-blob-url";
import type { QueuedRow } from "../../systems/thread/model/session";
import { motionEnabled } from "../ui/motion-flag";
import { cn } from "../ui/cn";

const MAX_VISIBLE = 3;
/** How long a taken row lingers while it fades out. */
const LEAVE_MS = 150;

const isHandoffRow = (r: QueuedRow): boolean => r.kind === "handoff";
/** Hand-offs wait on the owner, so they come first and never fold into "+N more". */
const handoffsFirst = (rows: readonly QueuedRow[]): QueuedRow[] => [...rows.filter(isHandoffRow), ...rows.filter((r) => !isHandoffRow(r))];
const labelOf = (r: QueuedRow): string => (r.kind === "answers" ? `${r.text} · ${r.pages ?? 0} ${r.pages === 1 ? "page" : "pages"}` : r.text);

function Thumb({ a }: { a: Attachment }) {
  const isImage = a.mimeType.startsWith("image/");
  const blob = isImage ? localBlob(a.id) : undefined;
  const url = useBlobUrl(blob);
  if (!url)
    return (
      <span data-testid="queued-file" className="flex h-8 max-w-24 shrink-0 items-center gap-1 rounded-md border bg-secondary px-1.5 text-xs max-md:h-9">
        {isImage ? <ImageIcon aria-hidden className="size-3.5 shrink-0" /> : <FileIcon aria-hidden className="size-3.5 shrink-0" />}
        <span className="truncate">{a.name}</span>
      </span>
    );
  return (
    <button
      type="button"
      data-testid="queued-thumb"
      aria-label={`Open ${a.name}`}
      onClick={() => {
        // A fresh URL: the row's own one is revoked when the row unmounts on ack, which could race the new tab.
        const fresh = URL.createObjectURL(blob!);
        window.open(fresh, "_blank", "noopener");
        setTimeout(() => URL.revokeObjectURL(fresh), 60_000);
      }}
      className="relative shrink-0 rounded-md focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:before:absolute pointer-coarse:before:-inset-1 pointer-coarse:before:content-['']"
    >
      {/* oxlint-disable-next-line @next/next/no-img-element -- a local blob: URL */}
      <img src={url} alt="" className="size-8 rounded-md border object-cover max-md:size-9" />
    </button>
  );
}

/** The image thumbnails of a queued message: 32px (36px on the phone), each a button that opens the image in a new tab. Bytes are this page's own upload; a file without them shows as a small name chip. */
function QueuedThumbs({ items }: { items: readonly Attachment[] }) {
  return (
    <span className="flex shrink-0 gap-1">
      {items.map((a) => (
        <Thumb key={a.id} a={a} />
      ))}
    </span>
  );
}

export interface QueuedStackProps {
  rows: QueuedRow[];
  /** Withdraw a row: the button shows only when given. */
  onRemove?: (id: string) => void;
  /** Edit a row: the button shows only when given. */
  onEdit?: (id: string) => void;
  /** Answer a hand-off row: Hand off (true) or ✕ (false, a decline). The row's buttons show only when given. */
  onHandoff?: (callId: string, yes: boolean) => void;
  /** Rows waiting on the owner that bring their own component; drawn first, outside the three-row limit. */
  lead?: ReactNode;
  className?: string;
}

// One slot width for every row (two 24px buttons on desktop, two 32px on the phone), so the "Queued" labels line up whether or not a row has actions.
export const ACTION_SLOT = "w-12 max-md:w-16";

export function QueuedStack({ rows, onRemove, onEdit, onHandoff, lead, className }: QueuedStackProps) {
  const [expanded, setExpanded] = useState(false);
  // Exit: a row that left `rows` stays mounted (same element, so its class change transitions) as "leaving" until LEAVE_MS passes.
  // State, not refs: the previous rows are compared during render (React's derived-state pattern), so StrictMode double renders are harmless.
  const [prev, setPrev] = useState(() => handoffsFirst(rows));
  const [leaving, setLeaving] = useState<Array<{ row: QueuedRow; at: number }>>([]);
  const motion = motionEnabled();
  const ordered = useMemo(() => handoffsFirst(rows), [rows]);
  if (prev !== ordered) {
    setPrev(ordered);
    const live = new Set(rows.map((r) => r.id));
    const shown = expanded ? prev.length : MAX_VISIBLE + prev.filter(isHandoffRow).length;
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

  if (rows.length + leaving.length === 0 && !lead) return null;
  // The limit counts the queued messages only.
  const handoffs = ordered.filter(isHandoffRow);
  const messages = ordered.filter((r) => !isHandoffRow(r));
  const shownMessages = expanded ? messages : messages.slice(0, MAX_VISIBLE);
  const visible = [...handoffs, ...shownMessages];
  const hidden = messages.length - shownMessages.length;
  // Draw order: a leaving row fades where it was.
  const drawn = visible.map((r) => ({ r, out: false }));
  for (const l of [...leaving].sort((a, b) => a.at - b.at)) drawn.splice(Math.min(l.at, drawn.length), 0, { r: l.row, out: true });
  const actionClass =
    "flex size-6 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground max-md:relative max-md:size-8 max-md:before:absolute max-md:before:-inset-1.5 max-md:before:content-[''] pointer-coarse:relative pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']"; // touch: 44px hit area
  // Touch: the hand-off buttons reach 44px in both directions through their ::before hit area, whatever their compact look.
  const declineClass = cn(actionClass, "max-md:before:-inset-2.5 pointer-coarse:before:-inset-2.5");
  const drawHandoff = (r: QueuedRow) => (
    <>
      <HandshakeIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{r.text}</span>
      {onHandoff && r.callId && (
        <>
          <button
            type="button"
            data-testid="handoff-confirm"
            onClick={() => onHandoff(r.callId!, true)}
            className="relative shrink-0 rounded-md bg-[var(--thread-accent,var(--primary))] px-2 py-0.5 text-xs font-medium text-[var(--thread-accent-foreground,var(--primary-foreground))] hover:opacity-90 max-md:py-1.5 max-md:before:absolute max-md:before:-inset-x-1 max-md:before:-inset-y-2.5 max-md:before:content-[''] pointer-coarse:before:absolute pointer-coarse:before:-inset-x-1 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']"
          >
            Hand off
          </button>
          <button type="button" aria-label="Decline hand-off" title="Decline" onClick={() => onHandoff(r.callId!, false)} className={declineClass}>
            <XIcon aria-hidden className="size-3.5" />
          </button>
        </>
      )}
    </>
  );
  const draw = (r: QueuedRow, out: boolean) => (
    <div
      key={r.id}
      data-testid="queued-row"
      data-kind={isHandoffRow(r) ? "handoff" : undefined}
      data-leaving={out ? "true" : undefined}
      className={cn(
        "flex h-7.5 items-center gap-2 rounded-md bg-(color:--queued-row) pr-1 pl-2.5 font-ui text-sm max-md:h-9",
        isHandoffRow(r) ? "text-foreground" : "group text-muted-foreground",
        r.attachments?.length && "h-11 max-md:h-12",
        "transition-[opacity,transform] duration-(--motion-fast)",
        out && "-translate-y-1 opacity-0",
      )}
    >
      {isHandoffRow(r) ? (
        drawHandoff(r)
      ) : (
        <>
          <ClockIcon aria-hidden className="size-3.5 shrink-0" />
          {r.attachments?.length ? <QueuedThumbs items={r.attachments} /> : null}
          {labelOf(r) ? <span className="min-w-0 flex-1 truncate">{labelOf(r)}</span> : <span className="flex-1" />}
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
        </>
      )}
    </div>
  );
  return (
    <div data-testid="queued-stack" className={cn("mb-1.5 flex flex-col gap-1 rounded-2xl border bg-card p-1.5 shadow-lg", className)}>
      {lead}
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
