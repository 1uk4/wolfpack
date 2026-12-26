"use client";
import { MESSAGE_BLOCK } from "../message-block";
import { useDeliveryToggle } from "./delivery-toggle";
import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { hashRoute } from "../../../../shared/manifest";
import { useFeatureThread } from "../../hooks";
import { MessageResponse } from "../../../../shared/ui/message";
import { WorkIdChip } from "../../../../shared/ui/work-id-chip";
import type { ThreadMessageOrigin } from "../../model/thread-message";

/** A thread-to-thread message (feature thread to home, or home to a feature thread): the You block (MESSAGE_BLOCK), "THREAD sender status" collapsed to that line until opened. */
export function ThreadMessage({ origin }: { origin: ThreadMessageOrigin }): ReactNode {
  const toHome = origin.to === "home";
  const featureId = toHome ? origin.from : origin.to;
  const hasFeature = featureId !== "home";
  const { title, thread } = useFeatureThread(hasFeature ? featureId : null);
  // The THREAD label says what it is: the title is the feature's own name.
  const feature = title ?? "feature";
  const { open, bodyId, onLine, chevron } = useDeliveryToggle("thread-message");
  return (
    <div data-testid="thread-message" data-direction={toHome ? "to-home" : "to-feature"} className={MESSAGE_BLOCK}>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the chevron is the keyboard toggle */}
      <div onClick={onLine} className="flex min-w-0 cursor-pointer items-center gap-2 font-ui text-xs text-muted-foreground">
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
            <p data-testid="thread-message-fallback" className="mb-1 text-muted-foreground">
              opener thread gone, delivered to home
            </p>
          )}
          <MessageResponse>{origin.body}</MessageResponse>
        </div>
      )}
    </div>
  );
}
