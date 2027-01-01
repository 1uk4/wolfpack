"use client";
import { CircleArrowUp, CircleX, Hand, PowerOff } from "lucide-react";
import type { ReactNode } from "react";
import type { Attention } from "../../thread/attention";
import { durationText, type ThreadLine, type WolfLink } from "../../thread/thread-state";

const label = "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 text-[11px] font-semibold leading-4";

export function NeedsYouLabel(): ReactNode {
  return <span className={`${label} border-transparent bg-status-attention text-black`}>Needs you</span>;
}

export function FailedLabel(): ReactNode {
  return <span className={`${label} border-status-error text-status-error`}>Failed</span>;
}

const ROLLED = [
  { key: "needsYou", Icon: Hand, look: "border-transparent bg-status-attention text-black", one: "Needs you", many: "need you", spoken: "needs you" },
  { key: "failed", Icon: CircleX, look: "border-status-error text-status-error", one: "Failed", many: "failed", spoken: "failed" },
  { key: "offline", Icon: PowerOff, look: "border-status-error text-status-error", one: "Offline", many: "offline", spoken: "offline" },
] as const;

/** One kind reads as words; two or more shrink to icon and count so the row's name keeps its room. */
export function RolledUp({ attention }: { attention: Attention | undefined }): ReactNode {
  const shown = ROLLED.filter((k) => (attention?.[k.key] ?? 0) > 0);
  return shown.map(({ key, Icon, look, one, many, spoken }) => {
    const n = attention![key];
    if (shown.length === 1)
      return (
        <span key={key} className={`${label} ${look}`}>
          {n > 1 ? `${n} ${many}` : one}
        </span>
      );
    const name = `${n} ${n > 1 ? many : spoken}`;
    return (
      <span key={key} role="img" aria-label={name} title={name} className={`${label} ${look}`}>
        <Icon className="size-3" aria-hidden="true" />
        {n}
      </span>
    );
  });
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
