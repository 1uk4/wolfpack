// Badge (a small pill: kind, stage, domain, count) and StatusDot (online, offline, needs-you amber, error). Colours come from the status tokens.
import type { ReactNode } from "react";
import { cn } from "./cn";

export type StatusTone = "online" | "offline" | "attention" | "error";

const DOT: Record<StatusTone, string> = {
  online: "bg-status-online",
  offline: "bg-muted-foreground",
  attention: "bg-status-attention",
  error: "bg-status-error",
};
const LABEL: Record<StatusTone, string> = { online: "Online", offline: "Offline", attention: "Needs you", error: "Error" };

/** A small coloured dot. It carries its meaning as a label for screen readers, and `label` overrides the default text. */
export function StatusDot({ tone, label, className }: { tone: StatusTone; label?: string; className?: string }): ReactNode {
  return (
    <span role="img" aria-label={label ?? LABEL[tone]} data-tone={tone} className={cn("inline-block size-2 shrink-0 rounded-full", DOT[tone], className)} />
  );
}

export type BadgeTone = "neutral" | StatusTone;
const BADGE: Record<BadgeTone, string> = {
  neutral: "border-border text-muted-foreground",
  online: "border-status-online/40 text-status-online",
  offline: "border-border text-muted-foreground",
  attention: "border-status-attention/40 text-status-attention",
  error: "border-status-error/40 text-status-error",
};

export function Badge({
  tone = "neutral",
  mono = false,
  className,
  children,
}: {
  tone?: BadgeTone;
  mono?: boolean;
  className?: string;
  children: ReactNode;
}): ReactNode {
  return (
    <span data-tone={tone} className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-xs", mono && "font-mono", BADGE[tone], className)}>
      {children}
    </span>
  );
}
