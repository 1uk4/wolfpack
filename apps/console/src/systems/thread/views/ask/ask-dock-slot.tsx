"use client";
// The empty box a free-text or Other field leaves for the chat bar's composer (it docks in here: mic, paste and drop, send = save the answer).
// This is the only composer; the sheet keeps no input of its own. Esc or the × hands the composer back to the bar.
import { useCallback, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import { setAskDockSlot } from "../../../../shared/chat-bar/ask-note";

export function AskDockSlot({ threadId, callId, label, onClose }: { threadId: string; callId: string; label: string; onClose(): void }): ReactNode {
  const ref = useCallback((el: HTMLElement | null) => setAskDockSlot(threadId, callId, el), [threadId, callId]);
  return (
    <div data-testid="ask-dock" className="overflow-hidden rounded-xl bg-background/60">
      <div className="flex items-center justify-between gap-2 px-3 pt-1.5 font-ui text-xs text-muted-foreground">
        <span className="min-w-0 truncate">Replying to: {label}</span>
        <button
          type="button"
          aria-label="Close the answer box"
          onClick={onClose}
          className="flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-accent max-md:size-11"
        >
          <XIcon aria-hidden className="size-3.5" />
        </button>
      </div>
      <div data-testid="ask-dock-slot" ref={ref} />
    </div>
  );
}
