"use client";
import { MESSAGE_BLOCK } from "../message-block";
import { useDeliveryToggle } from "./delivery-toggle";
import { FIND_SKIP_ATTR } from "../../model/find-dom";
import type { ReactNode } from "react";
import { MessageResponse } from "../../../../shared/ui/message";
import { cn } from "../../../../shared/ui/cn";
import { EVENT_LABEL, resolveChild, type ChildThread, type SubagentEvent, type SubagentOrigin } from "../../model/subagent-message";

const STATUS: Record<SubagentEvent, string> = { result: "", question: "", merge: "", warning: "", error: "text-destructive" };

/** A sub-agent's delivery to this thread: the You block (MESSAGE_BLOCK), "SUBAGENT name status" collapsed to that line until opened. The name opens the child when the page can. */
export function SubagentMessage({
  origin,
  children = [],
  onOpenChild,
  defaultOpen,
}: {
  origin: SubagentOrigin;
  children?: readonly ChildThread[];
  onOpenChild?: ((id: string) => void) | undefined;
  defaultOpen?: boolean;
}): ReactNode {
  const child = resolveChild(origin, children);
  const name = child?.title ?? origin.name ?? "sub-agent";
  const status = origin.duration ? `${EVENT_LABEL[origin.event]} in ${origin.duration}` : EVENT_LABEL[origin.event];
  const { open, bodyId, onLine, chevron } = useDeliveryToggle("subagent-message", defaultOpen);
  return (
    <div data-testid="subagent-message" data-event={origin.event} className={MESSAGE_BLOCK}>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the chevron is the keyboard toggle */}
      <div {...{ [FIND_SKIP_ATTR]: "" }} onClick={onLine} className="flex min-w-0 cursor-pointer items-center gap-2 font-ui text-xs text-muted-foreground">
        {chevron}
        <span data-testid="subagent-message-label" className="shrink-0 whitespace-nowrap font-medium uppercase tracking-wide">
          Subagent
        </span>
        {child && onOpenChild ? (
          <button
            type="button"
            data-testid="subagent-message-title"
            onClick={() => onOpenChild(child.id)}
            className="min-w-0 flex-1 truncate text-left font-mono hover:underline max-md:min-h-11"
          >
            {name}
          </button>
        ) : (
          <span data-testid="subagent-message-title" className="min-w-0 flex-1 truncate font-mono">
            {name}
          </span>
        )}
        <span data-testid="subagent-message-status" className={cn("shrink-0 whitespace-nowrap", STATUS[origin.event])}>
          {status}
        </span>
      </div>
      {open && (
        <div id={bodyId} data-testid="subagent-message-body" className="wp-prose text-foreground">
          <MessageResponse>{origin.body}</MessageResponse>
        </div>
      )}
    </div>
  );
}
