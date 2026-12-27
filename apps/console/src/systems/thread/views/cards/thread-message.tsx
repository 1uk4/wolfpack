"use client";
import { MESSAGE_BLOCK } from "../message-block";
import { useDeliveryToggle } from "./delivery-toggle";
import { FIND_SKIP_ATTR } from "../../model/find-dom";
import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { hashRoute } from "../../../../shared/manifest";
import { useFeatureThread } from "../../hooks";
import { MessageResponse } from "../../../../shared/ui/message";
import { WorkIdChip } from "../../../../shared/ui/work-id-chip";
import type { HandoffNoticeOrigin, ThreadMessageOrigin, WolfDeclinedOrigin, WolfMessageOrigin } from "../../model/thread-message";
import { HandoffCard } from "./handoff-card";

const HANDOFF_TITLE = { opened: "Handed off", declined: "Hand-off declined", dropped: "Hand-off closed" };

/** wolfd's notice of a declined message. */
export function WolfDeclined({ origin }: { origin: WolfDeclinedOrigin }): ReactNode {
  return <Notice direction="declined" title="Message declined" body={origin.body} />;
}

/** wolfd's notice of what became of a hand-off: the card for the thread it opened, else a titled notice. */
export function HandoffNotice({ origin }: { origin: HandoffNoticeOrigin }): ReactNode {
  if (origin.handoff) return <HandoffCard handoff={origin.handoff} />;
  return <Notice direction={`handoff-${origin.outcome}`} title={HANDOFF_TITLE[origin.outcome]} body={origin.body} />;
}

/** A wolfd notice: the same block, open from the start since it is short. */
function Notice({ direction, title, body }: { direction: string; title: string; body: string }): ReactNode {
  const { open, bodyId, onLine, chevron } = useDeliveryToggle("thread-message", true);
  return (
    <div data-testid="thread-message" data-direction={direction} className={MESSAGE_BLOCK}>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the chevron is the keyboard toggle */}
      <div {...{ [FIND_SKIP_ATTR]: "" }} onClick={onLine} className="flex min-w-0 cursor-pointer items-center gap-2 font-ui text-xs text-muted-foreground">
        {chevron}
        <span data-testid="thread-message-label" className="min-w-0 flex-1 truncate font-medium uppercase tracking-wide">
          {title}
        </span>
      </div>
      {open && (
        // Plain text, as the owner block: a reason or an error in it is not markdown.
        <div id={bodyId} data-testid="thread-message-body" className="wp-prose whitespace-pre-wrap text-foreground">
          {body}
        </div>
      )}
    </div>
  );
}

/** Another wolf's message: the same block, labelled with the sender. */
export function WolfMessage({ origin, defaultOpen }: { origin: WolfMessageOrigin; defaultOpen?: boolean }): ReactNode {
  const { open, bodyId, onLine, chevron } = useDeliveryToggle("thread-message", defaultOpen);
  const source = `From wolf ${origin.wolf}, not from the owner`;
  return (
    <div data-testid="thread-message" data-direction="from-wolf" className={MESSAGE_BLOCK}>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the chevron is the keyboard toggle */}
      <div {...{ [FIND_SKIP_ATTR]: "" }} onClick={onLine} className="flex min-w-0 cursor-pointer items-center gap-2 font-ui text-xs text-muted-foreground">
        {chevron}
        <span data-testid="thread-message-label" title={source} className="min-w-0 flex-1 truncate font-medium uppercase tracking-wide">
          {`From ${origin.wolf}`}
        </span>
        <span data-testid="thread-message-status" title={source} className="shrink-0 whitespace-nowrap">
          wolf, not owner
        </span>
      </div>
      {open && (
        <div id={bodyId} data-testid="thread-message-body" className="wp-prose text-foreground">
          <MessageResponse>{origin.body}</MessageResponse>
        </div>
      )}
    </div>
  );
}

/** A thread-to-thread message (feature thread to home, or home to a feature thread): the You block (MESSAGE_BLOCK), "THREAD sender status" collapsed to that line until opened. */
export function ThreadMessage({ origin, defaultOpen }: { origin: ThreadMessageOrigin; defaultOpen?: boolean }): ReactNode {
  const toHome = origin.to === "home";
  const featureId = toHome ? origin.from : origin.to;
  const hasFeature = featureId !== "home";
  const { title, thread } = useFeatureThread(hasFeature ? featureId : null);
  // The THREAD label says what it is: the title is the feature's own name.
  const feature = title ?? "feature";
  const { open, bodyId, onLine, chevron } = useDeliveryToggle("thread-message", defaultOpen);
  return (
    <div data-testid="thread-message" data-direction={toHome ? "to-home" : "to-feature"} className={MESSAGE_BLOCK}>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the chevron is the keyboard toggle */}
      <div {...{ [FIND_SKIP_ATTR]: "" }} onClick={onLine} className="flex min-w-0 cursor-pointer items-center gap-2 font-ui text-xs text-muted-foreground">
        {chevron}
        <span data-testid="thread-message-label" className="shrink-0 whitespace-nowrap font-medium uppercase tracking-wide">
          Thread
        </span>
        <span data-testid="thread-message-title" className="min-w-0 flex-1 truncate font-mono">
          {toHome ? feature : "home"}
        </span>
        <span data-testid="thread-message-status" className="shrink-0 whitespace-nowrap">
          {toHome ? "report" : "steer"}
        </span>
        {/* LiveChip's own wrapper is the flex item: hold it here so it never shrinks to one letter wide. */}
        {hasFeature && (
          <span data-testid="thread-message-chip" data-no-toggle="" className="shrink-0 whitespace-nowrap">
            <WorkIdChip id={featureId} />
          </span>
        )}
        {thread && (
          <a
            href={hashRoute("/threads", { id: thread.id })}
            data-testid="thread-message-open"
            aria-label="Open thread"
            title="Open thread"
            className="inline-flex shrink-0 whitespace-nowrap items-center justify-center gap-1 hover:text-foreground max-md:min-h-11 max-md:min-w-11"
          >
            <ArrowUpRight className="size-3" aria-hidden />
            <span className="max-sm:sr-only">Open thread</span>
          </a>
        )}
      </div>
      {open && (
        <div id={bodyId} data-testid="thread-message-body" className="wp-prose text-foreground">
          {origin.fallback === "opener-gone" && (
            <p {...{ [FIND_SKIP_ATTR]: "" }} data-testid="thread-message-fallback" className="mb-1 text-muted-foreground">
              opener thread gone, delivered to home
            </p>
          )}
          <MessageResponse>{origin.body}</MessageResponse>
        </div>
      )}
    </div>
  );
}
