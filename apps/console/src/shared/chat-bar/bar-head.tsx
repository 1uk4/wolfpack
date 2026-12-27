"use client";

/**
 * The bar's name row (docs/design/chat-bar-mockup.html, "Proposed"): the selected wolf is the switcher pill (avatar with status dot, name, the thread
 * title muted, a chevron) and every other wolf is a small chip whose press goes to that wolf's HOME thread. The right side is the icon group the caller passes.
 * On a phone the other wolves shrink to avatar + dot, and the selected pill drops the wolf name (the thread title stays, truncated).
 */
import { ChevronDownIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { attachable } from "../thread/chat-bar";
import { threadSlug } from "../thread/thread-adapter";
import { WorkingShimmer } from "../ui/working-shimmer";
import { WolfpackMark } from "../ui/wolfpack-mark";
import { cn } from "../ui/cn";
import { wolfHexOf } from "../wolf-color";
import { useAttachedThread } from "./attached-thread";

/** A wolf's round mark in its colour, with the presence dot on its corner. */
export function WolfAvatar({
  wolf,
  online,
  working = false,
  markTestId,
}: {
  wolf: string;
  online: boolean;
  working?: boolean;
  markTestId?: string;
}): ReactNode {
  const api = useAttachedThread();
  // Same function and inputs as the Settings rows: configured colour, else the hash of the home thread id (or `<name>/home` for a remote wolf).
  const color = wolfHexOf({ name: wolf, color: api?.wolves.find((w) => w.name === wolf)?.color }, api?.threads[wolf]);
  return (
    <span data-testid="wolf-avatar" data-wolf={wolf} className="relative inline-flex shrink-0">
      <span className="grid size-[22px] place-items-center rounded-full text-card" style={{ background: color }}>
        {working ? <WorkingShimmer size="inline" color="currentColor" /> : <WolfpackMark data-testid={markTestId} className="size-3.5" />}
      </span>
      <span
        data-testid="wolf-dot"
        data-online={online}
        className={cn(
          "absolute -right-[3px] -bottom-[3px] box-content size-2 rounded-full border-2 border-card",
          online ? "bg-status-online" : "bg-muted-foreground/40",
        )}
      />
    </span>
  );
}

interface Props {
  wolf: string;
  title: string;
  working: boolean;
  listening: boolean;
  open: boolean;
  chipRef: Ref<HTMLButtonElement>;
  phone: boolean;
  onToggle: () => void;
  /** The right-hand icon group (locate, settings, collapse). */
  children: ReactNode;
}

export function BarHead({ wolf, title, working, listening, open, chipRef, phone, onToggle, children }: Props) {
  const api = useAttachedThread()!;
  const online = (name: string) => (api.wolves.find((w) => w.name === name)?.status ?? "online") !== "offline";
  const others = api.wolves.filter((w) => !w.librarian && w.name !== wolf);
  const label = title; // the home thread is titled with the wolf name, and shows it
  const home = (name: string) => api.threads[name]?.find((t) => t.kind === "home" && attachable(t));
  return (
    <div className="flex h-8 items-center gap-2">
      <button
        ref={chipRef}
        type="button"
        data-testid="chat-bar-chip"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? "den-sheet-panel" : undefined}
        onClick={onToggle}
        title={`${wolf}: ${title}. Switch thread`}
        className={cn(
          "flex h-8 min-w-0 items-center gap-2 rounded-md px-1.5 font-ui text-sm font-semibold text-foreground transition-colors duration-(--motion-fast) hover:bg-accent",
          open && "bg-accent",
          phone && "relative flex-1 before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-['']",
        )}
      >
        <WolfAvatar wolf={wolf} online={online(wolf)} working={working} markTestId={working ? undefined : "chat-bar-wolf-mark"} />
        {!phone && <span className="shrink-0">{wolf}</span>}
        {(phone || title !== wolf) && (
          <span data-testid="chat-bar-chip-title" className={cn("min-w-0 truncate font-normal text-muted-foreground", phone && "flex-1 text-left")}>
            {phone ? label : `· ${label}`}
          </span>
        )}
        <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {listening && <span data-testid="chat-bar-listening" className="size-1.5 shrink-0 rounded-full bg-destructive" />}
      </button>
      {others.map((w) => {
        const h = home(w.name);
        return (
          <button
            key={w.name}
            type="button"
            data-testid="wolf-chip"
            data-wolf={w.name}
            disabled={!h}
            aria-label={`${w.name}: go to home thread`}
            title={`${w.name}: go to home thread`}
            onClick={() => h && api.attach({ wolf: w.name, threadId: h.id, slug: threadSlug(w.name, h.id) })}
            className={cn(
              "relative flex h-8 shrink-0 items-center gap-1.5 rounded-md pr-2 pl-1 font-ui text-sm text-muted-foreground transition-colors duration-(--motion-fast) hover:bg-accent hover:text-foreground disabled:opacity-50",
              phone && "hit-area px-1",
            )}
          >
            <WolfAvatar wolf={w.name} online={online(w.name)} />
            {!phone && <span>{w.name}</span>}
          </button>
        );
      })}
      {!phone && <span className="flex-1" />}
      <div data-testid="chat-bar-controls" className="flex shrink-0 items-center gap-1">
        {children}
      </div>
    </div>
  );
}
