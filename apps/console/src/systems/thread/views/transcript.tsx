"use client";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { Conversation, ConversationContent, ConversationEmptyState, ConversationScrollButton } from "../../../shared/ui/conversation";
import { Message, MessageContent, MessageResponse } from "../../../shared/ui/message";
import { TranscriptCode } from "./cards/mermaid-block";

/** Transcript markdown: fenced mermaid blocks draw as diagrams. */
const TRANSCRIPT_COMPONENTS = { code: TranscriptCode };
import { Reasoning, ReasoningContent, ReasoningTrigger } from "../../../shared/ui/reasoning";
import { renderItems, type RenderItem } from "../model/tool-rows";
import type { Attachment } from "@wolfpack/protocol";
import { ATTACHMENTS_PART, THREAD_COMPACTION_PART, type ViewMessage } from "../model/view-types";
import { messageAnchorId } from "../model/anchors";
import { FIND_ROOT_ATTR } from "../model/find-dom";
import { SentAttachments } from "./attachment-chips";
import { ViewCard } from "./view-card";
import { ObjectCard } from "./cards/object-registry";
import { SubagentMessage } from "./cards/subagent-message";
import { HandoffNotice, ThreadMessage, ToolOutcome, WolfDeclined, WolfMessage } from "./cards/thread-message";
import { parseSubagentMessage, type ChildThread } from "../model/subagent-message";
import { parseHandoffNotice, parseThreadMessage, parseToolOutcome, parseWolfDeclined, parseWolfMessage } from "../model/thread-message";
import { keepHeaderTop, shouldFollow, type HeaderAnchor } from "./scroll/scroll-anchor";
import { CompactionDivider } from "./compaction-divider";
import { freshStartPressId, withoutPageMarkers } from "../model/fresh-start/fresh-start";
import { useEarlierScroll } from "./scroll/earlier-scroll";
import { cn } from "../../../shared/ui/cn";
import { MESSAGE_BLOCK } from "./message-block";
import { restoreTop, takeNote, type ScrollNote } from "./scroll/scroll-note";

/** A tool row or a group of them: the page draws these (it owns their expand state). */
export type ToolRenderItem = Extract<RenderItem, { kind: "tool" | "group" }>;

export interface TranscriptProps {
  messages: ViewMessage[];
  hasMore: boolean;
  loadingEarlier: boolean;
  earlierCount: number;
  loadEarlier(): Promise<number>;
  /** Keep its identity until what it draws changes: a row renders again only when its props do. */
  renderTool(message: ViewMessage, item: ToolRenderItem): ReactNode;
  /** Reads the bytes of a sent image this page did not upload (after a reload); absent: such images show as file chips. */
  readAttachment?: ((id: string) => Promise<Blob>) | undefined;
  /** The thread shown: a show_view card taps through to its page when no viewer panel is mounted. */
  threadId?: string | undefined;
  /** Keys (`<messageId>:r<partIndex>`, `:d<partIndex>`) of reasoning and delivery blocks find opened. */
  revealed?: ReadonlySet<string> | undefined;
  /** The message an opened link points at: shown with a brief highlight. */
  flashId?: string | null | undefined;
  /** The parent's children: a sub-agent delivery names its child from these, and its title opens it through `onOpenChild`. */
  subagents?: readonly ChildThread[] | undefined;
  onOpenChild?: ((id: string) => void) | undefined;
  /** Extra classes for a message block (the read-only child transcript tints user messages by sender). */
  messageClass?: ((m: ViewMessage) => string | undefined) | undefined;
  /** Who wrote an owner-role message, when it is not the owner (the child transcript names the parent's brief): its label and colour classes. Default "You". */
  userBlock?: ((m: ViewMessage) => { label: string; className?: string } | undefined) | undefined;
  /** Call ids drawn as their own transcript item (a settled ask's record), never folded into a tool group. */
  standalone?: ReadonlySet<string> | undefined;
  /** False while the page is kept hidden; the scroll position is restored when it turns true again. Default true. */
  active?: boolean | undefined;
  /** Below the messages: notes, errors, cards. */
  children?: ReactNode;
}

/** Wires the scroll element of the conversation to the earlier-load rules. Renders nothing. */
function EarlierTop({
  hasMore,
  loadingEarlier,
  earlierCount,
  loadEarlier,
}: Pick<TranscriptProps, "hasMore" | "loadingEarlier" | "earlierCount" | "loadEarlier">): null {
  const { scrollRef } = useStickToBottomContext();
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(() => setEl(scrollRef.current), [scrollRef]);
  useEarlierScroll(el, { hasMore, loading: loadingEarlier, earlierCount, load: loadEarlier });
  return null;
}

/**
 * A hidden (kept) view loses its scroll position when the browser drops its box. The position is noted from the last measurement
 * taken while the box had a height (scroll events, the moment it hides), never from a zero-height one. When the view shows again it
 * goes back through the library: scrollToBottom (escapes ignored, so the box growing from 0 cannot un-stick it) if the reader was
 * at the bottom, else stopScroll (the library's escaped state) and the saved offset. All before the first paint.
 */
function ScrollKeeper({ active }: { active: boolean }): null {
  const { scrollRef, scrollToBottom, stopScroll } = useStickToBottomContext();
  const saved = useRef<ScrollNote | null>(null);
  // Held in refs so a re-render (new callback identities) never re-runs the restore over a reader's scroll.
  const toBottom = useRef(scrollToBottom);
  const stop = useRef(stopScroll);
  toBottom.current = scrollToBottom;
  stop.current = stopScroll;
  // Frozen from the moment of hide until the restore has run: scroll events from the box dropping or regrowing never reach the note.
  const frozen = useRef(false);
  const measure = (el: HTMLElement) => {
    saved.current = takeNote(saved.current, el, frozen.current);
  };
  // A hidden Activity detaches refs, and on reveal this keeper's layout effect runs before the scroller's ref is back; the DOM node itself survives, so keep our own handle.
  const box = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    box.current = el;
    const note = () => measure(el);
    el.addEventListener("scroll", note, { passive: true });
    return () => el.removeEventListener("scroll", note);
  }, [scrollRef]);
  useLayoutEffect(() => {
    const el = scrollRef.current ?? box.current;
    if (!active || !el) return;
    const s = saved.current;
    if (s) {
      // Set directly and now: the library scrolls in an animation frame, after the first paint (it showed the top first).
      el.scrollTop = restoreTop(s, el);
      if (s.bottom) void toBottom.current({ animation: "instant" }); // re-syncs its stuck state and follows later growth
      else stop.current(); // its resize observer would otherwise pull a scrolled-up view to the bottom
    } else measure(el); // seeds the note even if no scroll event ever fires
    frozen.current = false;
    return () => {
      measure(el);
      frozen.current = true;
    }; // hide: note once more, then freeze
  }, [active, scrollRef]);
  return null;
}

/** Selector for the headers that expand or collapse a block (tool rows, reasoning, compaction summary). */
const TOGGLE = "[aria-expanded], summary";

/**
 * A reader's own expand or collapse must not move the view. On click of a toggle the library's follow is released (so the growth
 * cannot pull the view to the bottom) and, once the layout has changed, the header goes back to its old offset from the top.
 */
function ToggleAnchor(): null {
  const { scrollRef, stopScroll } = useStickToBottomContext();
  const stop = useRef(stopScroll);
  stop.current = stopScroll;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      const header = (e.target as Element | null)?.closest?.(TOGGLE);
      if (!header || !el.contains(header)) return;
      const before: HeaderAnchor = { scrollTop: el.scrollTop, headerTop: header.getBoundingClientRect().top - el.getBoundingClientRect().top };
      if (!shouldFollow({ wasAtBottom: true, userToggle: true })) stop.current();
      const fix = () => {
        if (!header.isConnected) return;
        el.scrollTop = keepHeaderTop(before, header.getBoundingClientRect().top - el.getBoundingClientRect().top, el.scrollTop);
      };
      const frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 16);
      frame(() => {
        fix();
        frame(fix);
      });
    };
    el.addEventListener("click", onClick, true);
    return () => el.removeEventListener("click", onClick, true);
  }, [scrollRef]);
  return null;
}

/** The owner's own words: a user message that is not a delivery (sub-agent or thread) card. Its text, or null for a card. */
const ownerText = (m: ViewMessage): string | null => {
  if (m.role !== "user") return null;
  const texts = m.parts.filter((p) => p.type === "text").map((p) => p.text ?? "");
  if (
    texts.some(
      (t) => parseWolfMessage(t) || parseWolfDeclined(t) || parseHandoffNotice(t) || parseSubagentMessage(t) || parseThreadMessage(t) || parseToolOutcome(t),
    )
  )
    return null;
  return texts.join("\n");
};

/** The old console's owner block (thread-chat.tsx user-message): full width, a left bar, "You" over the text, the sent images beneath. */
const USER_BLOCK = MESSAGE_BLOCK;

const sentAttachments = (m: ViewMessage): Attachment[] | null => {
  const data = m.parts.find((p) => p.type === ATTACHMENTS_PART)?.data;
  return Array.isArray(data) && data.length > 0 ? (data as Attachment[]) : null;
};

function MessageBody({
  message,
  renderTool,
  revealed,
  subagents,
  onOpenChild,
  standalone,
  threadId,
}: {
  message: ViewMessage;
  threadId?: string | undefined;
  standalone?: ReadonlySet<string> | undefined;
  renderTool: TranscriptProps["renderTool"];
  revealed?: ReadonlySet<string> | undefined;
  subagents?: readonly ChildThread[] | undefined;
  onOpenChild?: ((id: string) => void) | undefined;
}): ReactNode {
  const items = renderItems(message.parts, message.id.startsWith("live-"), standalone);
  const running = message.parts.some((p) => p.streaming === true);
  const last = items.findLast((i) => i.kind !== "reasoning");
  return items.map((item) => {
    if (item.kind === "text" && message.role === "user") {
      const text = item.part.text ?? "";
      // Find opens a delivery block the way it opens reasoning: by remounting it open.
      const found = revealed?.has(`${message.id}:d${item.index}`) === true;
      const key = `t${item.index}${found ? "-found" : ""}`;
      const outcome = parseToolOutcome(text);
      if (outcome) return <ToolOutcome key={key} origin={outcome} defaultOpen={found} />;
      const wolf = parseWolfMessage(text);
      if (wolf) return <WolfMessage key={key} origin={wolf} defaultOpen={found} />;
      const declined = parseWolfDeclined(text);
      // Keyed by `found` too: find reopens a closed notice the first time only (a revealed key stays revealed).
      if (declined) return <WolfDeclined key={key} origin={declined} />;
      const handoff = parseHandoffNotice(text);
      if (handoff) return <HandoffNotice key={key} origin={handoff} threadId={threadId} />;
      const sub = parseSubagentMessage(text);
      if (sub)
        return (
          <SubagentMessage key={key} origin={sub} onOpenChild={onOpenChild} defaultOpen={found}>
            {subagents}
          </SubagentMessage>
        );
      const thread = parseThreadMessage(text);
      if (thread) return <ThreadMessage key={key} origin={thread} defaultOpen={found} />;
    }
    if (item.kind === "text")
      return (
        <MessageResponse key={`t${item.index}`} components={TRANSCRIPT_COMPONENTS} running={running && item === last}>
          {message.role === "assistant" ? withoutPageMarkers(item.part.text ?? "") : (item.part.text ?? "")}
        </MessageResponse>
      );
    if (item.kind === "reasoning") {
      return (
        // Find opens a block by remounting it open: the block keeps its own open state otherwise.
        <Reasoning
          key={`r${item.index}${revealed?.has(`${message.id}:r${item.index}`) ? "-found" : ""}`}
          isStreaming={item.part.streaming === true}
          defaultOpen={revealed?.has(`${message.id}:r${item.index}`) === true}
        >
          <ReasoningTrigger {...(typeof item.part.label === "string" ? { streamingLabel: item.part.label } : {})} />
          <ReasoningContent>{item.part.text ?? ""}</ReasoningContent>
        </Reasoning>
      );
    }
    if (item.kind === "tool" || item.kind === "group") return renderTool(message, item);
    if (item.kind === "object" && item.part.objectType === "view")
      return <ViewCard key={`o${item.index}`} data={item.part.data} {...(threadId ? { threadId } : {})} />;
    if (item.kind === "object") {
      const p = item.part;
      return (
        <ObjectCard
          key={`o${item.index}`}
          objectId={String(p.objectId ?? p.id ?? item.index)}
          objectType={String(p.objectType ?? "")}
          rev={typeof p.rev === "number" ? p.rev : 1}
          data={p.data}
        />
      );
    }
    return null;
  });
}

type RowProps = Pick<TranscriptProps, "renderTool" | "readAttachment" | "revealed" | "subagents" | "onOpenChild" | "standalone" | "threadId"> & {
  message: ViewMessage;
  flash: boolean;
  extraClass: string;
  whoLabel: string | undefined;
  whoClass: string | undefined;
};

/** One message, memoised so a streaming reply renders only what changed. Context, query, store and blob reads render it on their own. */
const TranscriptRow = memo(function TranscriptRow({
  message: m,
  flash,
  extraClass,
  whoLabel,
  whoClass,
  renderTool,
  readAttachment,
  revealed,
  subagents,
  onOpenChild,
  standalone,
  threadId,
}: RowProps): ReactNode {
  const compaction = m.parts.find((p) => p.type === THREAD_COMPACTION_PART);
  if (compaction) {
    const data = compaction.data as { summary?: string; reason?: string } | undefined;
    return <CompactionDivider summary={data?.summary ?? ""} {...(data?.reason ? { reason: data.reason } : {})} />;
  }
  const own = ownerText(m);
  const sent = sentAttachments(m);
  const frame = {
    id: messageAnchorId(m.id),
    [FIND_ROOT_ATTR]: "",
    "data-flash": flash || undefined,
    className: `scroll-mt-4 rounded-md transition-colors duration-700 data-flash:bg-accent ${extraClass}`,
  };
  if (freshStartPressId(m))
    return (
      <p {...frame} className={`${frame.className} text-xs text-muted-foreground`}>
        Fresh start: the handoff page was requested
      </p>
    );
  if (own !== null)
    return (
      <Message from={m.role} {...frame}>
        <div data-testid="user-message" className={cn(USER_BLOCK, whoClass)}>
          <div className="font-medium uppercase tracking-wide text-muted-foreground">{whoLabel ?? "You"}</div>
          <div data-testid="user-message-text" className="wp-prose whitespace-pre-wrap text-foreground">
            {own}
          </div>
          {sent && <SentAttachments items={sent} read={readAttachment} />}
        </div>
      </Message>
    );
  // Deliveries are blocks, not the owner's bubble: drawn as a speaker other than the owner so no right-aligned user styling applies.
  return (
    <Message from={m.role === "user" ? "assistant" : m.role} {...frame}>
      <MessageContent>
        <MessageBody
          message={m}
          renderTool={renderTool}
          revealed={revealed}
          subagents={subagents}
          onOpenChild={onOpenChild}
          standalone={standalone}
          threadId={threadId}
        />
        {sent && <SentAttachments items={sent} read={readAttachment} />}
      </MessageContent>
    </Message>
  );
});

/** The messages of a thread with their paging: a "Show earlier" control at the top, a divider where history was summarised. */
export function Transcript({
  messages,
  hasMore,
  loadingEarlier,
  earlierCount,
  loadEarlier,
  renderTool,
  readAttachment,
  revealed,
  flashId,
  subagents,
  onOpenChild,
  messageClass,
  userBlock,
  standalone,
  threadId,
  active = true,
  children,
}: TranscriptProps): ReactNode {
  // Read at click time, so a new callback from the page does not render every row again.
  const openRef = useRef(onOpenChild);
  openRef.current = onOpenChild;
  const openChild = useCallback((id: string) => openRef.current?.(id), []);
  return (
    <Conversation className="min-h-0 flex-1">
      <ScrollKeeper active={active} />
      <ToggleAnchor />
      <EarlierTop hasMore={hasMore} loadingEarlier={loadingEarlier} earlierCount={earlierCount} loadEarlier={loadEarlier} />
      <ConversationContent data-testid="transcript-column" className="w-full px-4 pb-10 pt-[calc(1rem+var(--status-offset,0px))] md:px-6">
        {(hasMore || loadingEarlier) && (
          <button
            type="button"
            data-testid="load-earlier"
            disabled={loadingEarlier}
            onClick={() => void loadEarlier()}
            className="mx-auto flex min-h-11 items-center gap-2 rounded-md px-4 text-xs text-muted-foreground hover:text-foreground disabled:opacity-60"
          >
            {loadingEarlier && <Loader2 className="size-4 animate-spin" />}
            {loadingEarlier ? "Loading earlier messages…" : "Show earlier messages"}
          </button>
        )}
        {messages.length === 0 && <ConversationEmptyState />}
        {messages.map((m) => {
          const who = userBlock?.(m);
          return (
            <TranscriptRow
              key={m.id}
              message={m}
              flash={flashId === m.id}
              extraClass={messageClass?.(m) ?? ""}
              whoLabel={who?.label}
              whoClass={who?.className}
              renderTool={renderTool}
              readAttachment={readAttachment}
              revealed={revealed}
              subagents={subagents}
              onOpenChild={onOpenChild && openChild}
              standalone={standalone}
              threadId={threadId}
            />
          );
        })}
        {children}
      </ConversationContent>
      <ConversationScrollButton />
    </Conversation>
  );
}
