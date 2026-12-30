"use client";
// One row of the needs-you list (the pinned section in the Threads list): the headline, the work item chip, and Approve / Reject for an approval.
import { MessageCircleQuestion, Repeat, ShieldCheck } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { NeedsYouItem } from "@wolfpack/protocol";
import { useNeedsYouClearLoop, useNeedsYouDecision } from "../query/needs-you-hooks";
import { WorkIdChip } from "../ui/work-id-chip";
import { Button } from "../ui/page";
import { ageText } from "./needs-you-model";
import { toolAskIdOf } from "../tool-ask/card-meta";
import { ToolAskPanel } from "../tool-ask/tool-ask-panel";
import { loopHref, OpenLoopThread, useOpenLoopRun } from "./needs-you-loop-open";

/** How often the ages on the list are refreshed. */
export const AGE_TICK_MS = 30_000;

const KIND_LABEL: Record<string, string> = { archive: "Archive", graduate: "Graduate", reassign: "Reassign", conflict: "Conflict" };

interface ItemProps {
  item: NeedsYouItem;
  href: string | null;
  canAct: boolean;
  now: number;
}

export function Item(props: ItemProps): ReactNode {
  const { item } = props;
  const askId = item.approvalKind === "tool_call" ? item.requestId : toolAskIdOf(item.card);
  if (!askId) return <PlainItem {...props} />;
  return (
    <li>
      <ToolAskPanel askId={askId} />
    </li>
  );
}

function PlainItem({ item, href, canAct, now }: ItemProps): ReactNode {
  const act = useNeedsYouDecision();
  const clear = useNeedsYouClearLoop();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [sent, setSent] = useState<"approve" | "reject" | null>(null);
  const decide = async (decision: "approve" | "reject", okText: string): Promise<void> => {
    setSent(decision);
    try {
      await act.run({ rid: item.requestId!, decision, ...(decision === "reject" ? { reason } : {}) }, okText);
    } finally {
      setSent(null);
    }
  };
  const [threadFailed, setThreadFailed] = useState(false);
  const openRun = useOpenLoopRun(item, setThreadFailed);
  const Icon = item.kind === "card" ? MessageCircleQuestion : item.kind === "loop" ? Repeat : ShieldCheck;
  const where = item.kind === "card" ? [item.wolf, item.hostTitle ?? item.threadTitle].filter(Boolean).join(" · ") : "";
  // An approval or conflict row names the work item: "Archive: <title>" and its id chip; with no title, "Archive approval" and the chip.
  const label = item.approvalKind ? (KIND_LABEL[item.approvalKind] ?? item.approvalKind) : "";
  const headline =
    item.kind === "card" || item.kind === "loop"
      ? item.headline
      : item.title
        ? `${label}: ${item.title}`
        : item.kind === "conflict"
          ? "Conflict"
          : `${label} approval`;
  const body = (
    <>
      <span className={`${item.kind === "loop" ? "line-clamp-2" : "truncate"} text-sm font-medium`}>{headline}</span>
      <span className="flex min-w-0 items-center gap-1 truncate text-xs text-muted-foreground">
        {item.kind !== "card" && item.workId ? <WorkIdChip id={item.workId} inert /> : null}
        <span className="truncate">
          {where}
          {where ? " · " : ""}
          {ageText(item.raisedAt, now)}
        </span>
      </span>
    </>
  );
  const link = item.kind === "loop" ? loopHref(item) : href;
  const askable = item.kind === "approval" && item.requestId;
  return (
    <li className="flex flex-col gap-1 px-4 py-2">
      <div className="flex items-start gap-2">
        <Icon className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        {link ? (
          <a
            href={link}
            onClick={(e) => {
              if (item.kind !== "loop" || !item.threadId || e.metaKey || e.ctrlKey || e.shiftKey || e.button > 0) return;
              e.preventDefault();
              openRun.go();
            }}
            className="flex min-h-11 min-w-0 flex-1 flex-col justify-center"
          >
            {body}
          </a>
        ) : (
          <div className="flex min-h-11 min-w-0 flex-1 flex-col justify-center">{body}</div>
        )}
        {item.kind === "loop" && item.workId ? (
          <div className="flex shrink-0 items-center gap-2">
            <OpenLoopThread item={item} open={openRun} />
            <Button
              label={`Clear ${headline}`}
              disabled={!canAct || clear.busy}
              busy={clear.busy}
              onClick={() => void clear.run({ workId: item.workId! }, "Cleared")}
            >
              Clear
            </Button>
          </div>
        ) : null}
      </div>
      {askable ? (
        <div className="flex flex-wrap items-center gap-2 pl-6">
          {rejecting ? (
            <>
              <input
                aria-label="Reason (optional)"
                placeholder="Reason (optional)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="min-h-11 min-w-0 flex-1 rounded-md border border-border bg-transparent px-2 text-sm"
              />
              <Button danger disabled={!canAct || act.busy} busy={sent === "reject"} onClick={() => void decide("reject", "Rejected")}>
                Reject
              </Button>
              <Button onClick={() => setRejecting(false)}>Cancel</Button>
            </>
          ) : (
            <>
              <Button disabled={!canAct || act.busy} busy={sent === "approve"} onClick={() => void decide("approve", "Approved")}>
                Approve
              </Button>
              <Button danger disabled={!canAct || act.busy} onClick={() => setRejecting(true)}>
                Reject
              </Button>
            </>
          )}
        </div>
      ) : null}
      {threadFailed ? (
        <p role="alert" className="pl-6 text-xs text-destructive">
          Couldn't check the thread. Try again.
        </p>
      ) : null}
      {clear.notice && !clear.notice.ok ? (
        <p role="alert" className="pl-6 text-xs text-destructive">
          {clear.notice.text}
        </p>
      ) : null}
      {act.notice && !act.notice.ok ? (
        <p role="alert" className="pl-6 text-xs text-destructive">
          {act.notice.text}
        </p>
      ) : null}
    </li>
  );
}
