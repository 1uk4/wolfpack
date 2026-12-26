"use client";

/** The switcher panel's top section: every non-librarian wolf with its presence, the current one marked. A pick goes to that wolf's home thread. */
import { CheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import { attachable, type AttachedRef } from "../../thread/chat-bar";
import { threadSlug } from "../../thread/thread-adapter";
import { cn } from "../../ui/cn";
import { useAttachedThread } from "../attached-thread";
import { WolfAvatar } from "../bar-head";

/** `onPick` undefined: switching is not possible right now (a send is in flight), so the rows are disabled. */
export function WolfList({ current, onPick }: { current: string; onPick: ((ref: AttachedRef) => void) | undefined }): ReactNode {
  const api = useAttachedThread()!;
  return (
    <div role="group" aria-label="Wolves" data-testid="wolf-list">
      {api.wolves
        .filter((w) => !w.librarian)
        .map((w) => {
          const home = api.threads[w.name]?.find((t) => t.kind === "home" && attachable(t));
          const online = (w.status ?? "online") !== "offline";
          const mine = w.name === current;
          return (
            <button
              key={w.name}
              type="button"
              data-testid="wolf-chip"
              data-wolf={w.name}
              aria-current={mine ? "true" : undefined}
              disabled={!home || !onPick}
              title={`${w.name}: go to home thread`}
              onClick={() => home && onPick?.({ wolf: w.name, threadId: home.id, slug: threadSlug(w.name, home.id) })}
              className={cn(
                "flex h-(--control-h) w-full items-center gap-2 rounded-md px-2.5 text-left font-prose text-sm hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none disabled:opacity-60 max-md:min-h-11",
                mine && "font-semibold",
              )}
            >
              <WolfAvatar wolf={w.name} online={online} />
              <span className="min-w-0 truncate">{w.name}</span>
              {!online && <em className="shrink-0 text-xs font-normal text-muted-foreground not-italic">offline</em>}
              {!home && <em className="shrink-0 text-xs font-normal text-muted-foreground not-italic">no home thread</em>}
              <span className="flex-1" />
              {mine && <CheckIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
            </button>
          );
        })}
    </div>
  );
}
