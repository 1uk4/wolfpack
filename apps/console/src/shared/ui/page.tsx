"use client";
// Small page pieces every system view uses: header, load/empty/error states, rows, buttons and a phone "Filters" button.
// Tap targets are 44px (min-h-11); colours work in both themes (token colours, neutral alpha tints, no hard-coded white/black text).
import { Loader2, SlidersHorizontal } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { LoadingState } from "./states";
import type { Tone } from "./types";

export function PageHeader({ title, note, actions }: { title: string; note?: ReactNode; actions?: ReactNode }): ReactNode {
  return (
    <header className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
      <div className="min-w-0">
        <h1 className="text-lg font-medium">{title}</h1>
        {note ? <div className="text-xs text-muted-foreground">{note}</div> : null}
      </div>
      {actions}
    </header>
  );
}

/** The state of a view that is not showing data yet: loading, empty or failed (with a retry). */
export function StateBlock({
  kind,
  text,
  onRetry,
  inline,
}: {
  kind: "loading" | "empty" | "error";
  text: string;
  onRetry?: () => void;
  inline?: boolean;
}): ReactNode {
  if (kind === "loading") return <LoadingState label={text} inline={inline} className={inline ? "p-4" : undefined} />;
  return (
    <div role={kind === "error" ? "alert" : "status"} className="flex flex-col items-start gap-2 p-4 text-sm text-muted-foreground">
      <p className={kind === "error" ? "text-destructive" : ""}>{text}</p>
      {kind === "error" && onRetry ? <Button onClick={onRetry}>Retry</Button> : null}
    </div>
  );
}

export function List({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <ul aria-label={label} className="flex flex-col divide-y divide-neutral-500/15">
      {children}
    </ul>
  );
}

/** One list row: title and detail on the left, status and actions on the right (wraps on a phone). */
/** `highlight` marks a row that belongs to the thread in view: an accent edge and background, the row stays in place. */
export function Row({
  title,
  detail,
  status,
  children,
  highlight,
  leading,
  keepText,
}: {
  leading?: ReactNode;
  keepText?: boolean;
  title: ReactNode;
  detail?: ReactNode;
  status?: ReactNode;
  children?: ReactNode;
  highlight?: boolean;
}): ReactNode {
  return (
    <li
      data-highlight={highlight ? "true" : undefined}
      className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3${highlight ? " border-l-2 border-ring bg-accent" : ""}`}
    >
      {leading ? <span className="flex shrink-0 items-center">{leading}</span> : null}
      <div className={`${keepText ? "min-w-[min(12rem,100%)]" : "min-w-0"} flex-1`}>
        <div className="flex items-center gap-2 text-sm font-medium">
          <span className="truncate">{title}</span>
          {status}
        </div>
        {detail ? <div className="text-xs text-muted-foreground">{detail}</div> : null}
      </div>
      {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
    </li>
  );
}

const TONES: Record<Tone, string> = {
  ok: "bg-green-500/15 text-green-700 dark:text-green-400",
  warn: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  bad: "bg-red-500/15 text-red-700 dark:text-red-400",
  idle: "bg-neutral-500/15 text-neutral-600 dark:text-neutral-400",
};

export function Chip({ tone = "idle", children }: { tone?: Tone; children: ReactNode }): ReactNode {
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${TONES[tone]}`}>{children}</span>;
}

export function Button({
  children,
  onClick,
  disabled,
  danger,
  title,
  type = "button",
  label,
  describedBy,
  busy,
  onKeyDown,
}: {
  describedBy?: string;
  onKeyDown?: (e: KeyboardEvent) => void;
  children: ReactNode;
  busy?: boolean;
  onClick?: (e: MouseEvent) => void;
  disabled?: boolean;
  danger?: boolean;
  title?: string;
  type?: "button" | "submit";
  label?: string;
}): ReactNode {
  return (
    <button
      type={type}
      aria-label={label}
      aria-describedby={describedBy}
      onClick={onClick}
      onKeyDown={onKeyDown}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      title={title}
      className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md border px-3 text-sm hover:bg-neutral-500/10 focus-visible:border-ring disabled:opacity-50 ${danger ? "border-red-500/40 text-red-600 dark:text-red-400" : "border-neutral-500/30"}`}
    >
      {busy ? <Loader2 data-testid="busy-spinner" aria-hidden className="size-4 animate-spin" /> : null}
      {children}
    </button>
  );
}

/** How long a pending "Confirm" waits before it goes back to the plain button. */
const CONFIRM_TIMEOUT_MS = 8000;
/** A pointer click this soon after the confirm button appears is the second half of a double click on the first one. */
const CONFIRM_GUARD_MS = 450;

/**
 * A destructive action asks twice: the first tap turns the button into "Confirm <label>" plus Cancel and moves focus to Confirm.
 * It goes back to the plain button when focus leaves the pair or after a few seconds.
 */
export function ConfirmButton({
  label,
  onConfirm,
  disabled,
  busy,
  danger = true,
  title,
  confirmLabel,
  confirmTitle,
}: {
  label: string;
  onConfirm: () => void;
  disabled?: boolean;
  busy?: boolean;
  danger?: boolean;
  title?: string;
  confirmLabel?: string;
  confirmTitle?: string;
}): ReactNode {
  const [asking, setAsking] = useState(false);
  const box = useRef<HTMLSpanElement | null>(null);
  const openedAt = useRef(0);
  const answered = useRef(false);
  // Safari does not focus a button on a mouse press and may blur the focused one first, so a blur during a press inside the pair is not leaving.
  const pressing = useRef(false);
  useEffect(() => {
    if (!asking) return;
    box.current?.querySelector("button")?.focus();
    const t = setTimeout(() => setAsking(false), CONFIRM_TIMEOUT_MS);
    const down = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setAsking(false);
    };
    const up = () => (pressing.current = false);
    document.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      clearTimeout(t);
      document.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      pressing.current = false;
    };
  }, [asking]);
  if (!asking)
    return (
      <Button
        danger={danger}
        disabled={disabled}
        busy={busy}
        title={title}
        onClick={(e) => {
          if (e.detail > 1) return;
          openedAt.current = Date.now();
          answered.current = false;
          setAsking(true);
        }}
      >
        {label}
      </Button>
    );
  return (
    <span
      ref={box}
      className="contents"
      onPointerDown={() => (pressing.current = true)}
      onBlur={(e) => {
        if (!pressing.current && !box.current?.contains(e.relatedTarget as Node | null)) setAsking(false);
      }}
    >
      <Button
        danger={danger}
        title={confirmTitle}
        onKeyDown={(e) => {
          if (e.repeat) e.preventDefault(); // a held Enter must not answer the ask it opened
        }}
        onClick={(e) => {
          // detail 0 is the keyboard; above 1 is a repeat click.
          if (answered.current || e.detail > 1 || (e.detail === 1 && Date.now() - openedAt.current < CONFIRM_GUARD_MS)) return;
          answered.current = true;
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel ?? `Confirm ${label.toLowerCase()}`}
      </Button>
      <Button onClick={() => setAsking(false)}>Cancel</Button>
    </span>
  );
}

/** Filters sit behind a "Filters" button on a phone (data first) and are always shown from md up. */
export function Filters({ children, active = 0 }: { children: ReactNode; active?: number }): ReactNode {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="px-4 pt-2">
      <div className="md:hidden">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((o) => !o)}
          className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md border border-neutral-500/30 px-3 text-sm hover:bg-neutral-500/10"
        >
          <SlidersHorizontal aria-hidden="true" className="size-4" />
          Filters{active > 0 ? ` (${active})` : ""}
        </button>
      </div>
      <div id={id} className={`${open ? "mt-2 flex" : "hidden"} flex-wrap items-center gap-2 md:mt-0 md:flex`}>
        {children}
      </div>
    </div>
  );
}

/** Section tabs as links, so each section has its own hash address. */
export function Tabs({ label, items, current }: { label: string; items: { id: string; label: string; href: string }[]; current: string }): ReactNode {
  return (
    <nav aria-label={label} className="flex gap-1 overflow-x-auto px-4 pt-3">
      {items.map((t) => (
        <a
          key={t.id}
          href={t.href}
          aria-current={t.id === current ? "page" : undefined}
          className="inline-flex min-h-11 shrink-0 items-center rounded-md px-3 text-sm hover:bg-neutral-500/10 aria-[current=page]:bg-neutral-500/15 aria-[current=page]:font-medium"
        >
          {t.label}
        </a>
      ))}
    </nav>
  );
}
