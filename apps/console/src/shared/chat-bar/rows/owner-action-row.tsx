"use client";

/**
 * A row in the chat's queued list that waits on the owner: "from → to: text", the whole text behind a button, Send and ✕. Props in, nothing
 * fetched: the caller says what is being sent, how it ended and what failed. Text is drawn as plain text, never as markup.
 */
import { useId, useRef, useState } from "react";
import { ChevronDownIcon, Loader2Icon, SendIcon, XIcon } from "lucide-react";
import { cn } from "../../ui/cn";

export interface OwnerActionRowProps {
  from: string;
  to: string;
  text: string;
  labels: {
    send: string;
    /** Accessible names; `of` is what the row holds, e.g. "message". */
    of: string;
  };
  busy?: "send" | "decline" | undefined;
  /** How it ended: replaces the buttons until the row goes. */
  outcome?: string | undefined;
  error?: string | undefined;
  disabled?: boolean;
  onSend: () => void;
  onDecline: () => void;
}

const TAP = "max-md:min-h-11 max-md:min-w-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11";

export function OwnerActionRow({ from, to, text, labels, busy, outcome, error, disabled, onSend, onDecline }: OwnerActionRowProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const off = disabled || busy !== undefined;
  // The pressed button is disabled and then removed; focus moves to the one control that stays, so a keyboard user keeps their place.
  const toggle = useRef<HTMLButtonElement>(null);
  const press = (act: () => void) => () => {
    toggle.current?.focus();
    act();
  };
  return (
    <div data-testid="owner-action-row" className="rounded-md bg-(color:--queued-row) font-ui text-sm text-foreground">
      {/* Sticks to the top of the scrolling list, so Send, ✕ and the failure stay in reach while a long text is read. */}
      <div className="sticky top-0 z-10 rounded-md bg-(color:--queued-row) py-0.5 pr-1 pl-1">
        <div className="flex items-center gap-1">
          <button
            ref={toggle}
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-label={`${open ? "Hide" : "Show"} ${labels.of} from ${from} to ${to}`}
            onClick={() => setOpen(!open)}
            className={cn("flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 text-left hover:bg-accent", TAP)}
          >
            <ChevronDownIcon aria-hidden className={cn("size-3.5 shrink-0", !open && "-rotate-90")} />
            <span className="min-w-0 flex-1 truncate">
              {from} → {to}: {open ? "" : text}
            </span>
          </button>
          <span role="status" className={cn("shrink-0 text-xs text-muted-foreground", outcome && "px-2")}>
            {outcome}
          </span>
          {outcome ? null : (
            <>
              <button
                type="button"
                aria-label={`${labels.send} ${labels.of} to ${to}`}
                aria-busy={busy === "send" || undefined}
                disabled={off}
                onClick={press(onSend)}
                className={cn(
                  "flex min-h-7 shrink-0 items-center justify-center gap-1 rounded-md bg-[var(--thread-accent,var(--primary))] px-2 text-xs font-medium text-[var(--thread-accent-foreground,var(--primary-foreground))] hover:opacity-90 disabled:opacity-50",
                  TAP,
                )}
              >
                {busy === "send" ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : <SendIcon aria-hidden className="size-3.5" />}
                {labels.send}
              </button>
              <button
                type="button"
                aria-label={`Decline ${labels.of} to ${to}`}
                aria-busy={busy === "decline" || undefined}
                title="Decline"
                disabled={off}
                onClick={press(onDecline)}
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50 max-md:size-11 pointer-coarse:size-11"
              >
                {busy === "decline" ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : <XIcon aria-hidden className="size-3.5" />}
              </button>
            </>
          )}
        </div>
        {error ? (
          <p role="alert" className="px-2 pb-1 text-xs break-words text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <div id={bodyId} hidden={!open} className="px-2 py-1 break-words whitespace-pre-wrap">
        {open ? text : null}
      </div>
    </div>
  );
}
