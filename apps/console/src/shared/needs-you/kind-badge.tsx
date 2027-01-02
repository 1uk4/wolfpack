"use client";
import type { ReactNode } from "react";
import { Archive, ArrowRightLeft, CircleHelp, GitMerge, GraduationCap, MessageSquare, type LucideIcon } from "lucide-react";
import { APPROVAL_KINDS, type ApprovalKind } from "@wolfpack/protocol";

const KIND_TEXT: Record<ApprovalKind, string> = {
  graduate: "Graduate into the KB",
  archive: "Archive",
  reassign: "Reassign",
  conflict: "Resolve a conflict",
  message: "Send a message",
  tool_call: "Run a tool call",
};
const KIND_BADGE: Record<ApprovalKind, { Icon: LucideIcon; tone: string }> = {
  graduate: { Icon: GraduationCap, tone: "border-status-online/40 bg-status-online/10 text-status-online" },
  archive: { Icon: Archive, tone: "border-status-error/40 bg-status-error/10 text-status-error" },
  reassign: { Icon: ArrowRightLeft, tone: "border-thread-accent/40 bg-thread-accent/10 text-thread-accent" },
  conflict: { Icon: GitMerge, tone: "border-status-attention/40 bg-status-attention/10 text-status-attention" },
  message: { Icon: MessageSquare, tone: "border-thread-accent/40 bg-thread-accent/10 text-thread-accent" },
  tool_call: { Icon: CircleHelp, tone: "border-status-attention/40 bg-status-attention/10 text-status-attention" },
};
const isKind = (k: string): k is ApprovalKind => (APPROVAL_KINDS as readonly string[]).includes(k);

/** The request kind as an icon-only coloured pill; the label is its aria-label and hover text. */
export function KindBadge({ kind }: { kind: string }): ReactNode {
  const known = isKind(kind);
  const { Icon, tone } = known ? KIND_BADGE[kind] : { Icon: CircleHelp, tone: "border-border text-muted-foreground" };
  const label = known ? KIND_TEXT[kind] : kind;
  return (
    <span role="img" aria-label={label} title={label} data-kind={kind} className={`inline-flex items-center rounded-full border px-2 py-0.5 ${tone}`}>
      <Icon aria-hidden className="size-3.5" />
    </span>
  );
}
