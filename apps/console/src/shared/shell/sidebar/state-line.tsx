"use client";
import { CircleArrowUp, PowerOff } from "lucide-react";
import type { ReactNode } from "react";
import type { Attention } from "../../thread/attention";
import { durationText, type ThreadLine, type WolfLink } from "../../thread/thread-state";

const label = "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 text-[11px] font-semibold leading-4";

export function NeedsYouLabel({ count = 1 }: { count?: number }): ReactNode {
  return <span className={`${label} border-transparent bg-status-attention text-black`}>{count > 1 ? `${count} need you` : "Needs you"}</span>;
}

export function FailedLabel({ count = 1 }: { count?: number }): ReactNode {
  return <span className={`${label} border-status-error text-status-error`}>{count > 1 ? `${count} failed` : "Failed"}</span>;
}

export function RolledUp({ attention }: { attention: Attention | undefined }): ReactNode {
  if (!attention) return null;
  return (
    <>
      {attention.needsYou > 0 ? <NeedsYouLabel count={attention.needsYou} /> : null}
      {attention.failed > 0 ? <FailedLabel count={attention.failed} /> : null}
    </>
  );
}

export function AwayLabel({ link }: { link: Exclude<WolfLink, "online"> }): ReactNode {
  const Icon = link === "updating" ? CircleArrowUp : PowerOff;
  return (
    <span className={`${label} ${link === "updating" ? "border-border text-muted-foreground" : "border-status-error text-status-error"}`}>
      <Icon className="size-3" aria-hidden="true" />
      {link === "updating" ? "Updating" : "Offline"}
    </span>
  );
}

export function StateLine({ line }: { line: NonNullable<ThreadLine> }): ReactNode {
  const time = durationText(line.since, Date.now());
  if (line.kind === "needs-you")
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <NeedsYouLabel />
        {time}
      </span>
    );
  if (line.kind === "failed") return <FailedLabel />;
  if (line.kind === "errored") return <span className="text-status-error">Stopped with an error</span>;
  const quiet = durationText(line.quietSince, Date.now());
  return (
    <span className="text-foreground">
      {line.kind === "compacting" ? "Compacting…" : "Working…"}
      {quiet ? <span className="text-muted-foreground"> no output for {quiet}</span> : time ? <span className="text-muted-foreground"> · {time}</span> : null}
    </span>
  );
}
