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

const ATTENTION_LOOK = "border-transparent bg-status-attention text-black";
const ERROR_LOOK = "border-status-error text-status-error";

interface Rolled {
  key: string;
  Icon: typeof Hand;
  look: string;
  n: number;
  text: string;
  name: string;
  /** The visible text alone doesn't say what was counted. */
  named: boolean;
}

function rolled(a: Attention): Rolled[] {
  const { needsYou, failed, errored, offline } = a;
  const broken = failed + errored;
  const brokenName = [failed ? `${failed} failed` : "", errored ? `${errored} stopped with an error` : ""].filter(Boolean).join(", ");
  const brokenText = errored === 0 ? (broken > 1 ? `${broken} failed` : "Failed") : broken > 1 ? `${broken} errors` : "Error";
  return [
    {
      key: "needsYou",
      Icon: Hand,
      look: ATTENTION_LOOK,
      n: needsYou,
      text: needsYou > 1 ? `${needsYou} need you` : "Needs you",
      name: `${needsYou} ${needsYou > 1 ? "need you" : "needs you"}`,
      named: false,
    },
    { key: "failed", Icon: CircleX, look: ERROR_LOOK, n: broken, text: brokenText, name: brokenName, named: errored > 0 },
    {
      key: "offline",
      Icon: PowerOff,
      look: ERROR_LOOK,
      n: offline,
      text: offline > 1 ? `${offline} offline` : "Offline",
      name: `${offline} offline`,
      named: false,
    },
  ].filter((k) => k.n > 0);
}

export function RolledUp({ attention }: { attention: Attention | undefined }): ReactNode {
  const shown = attention ? rolled(attention) : [];
  return shown.map(({ key, Icon, look, n, text, name, named }) => {
    if (shown.length === 1)
      return (
        <span key={key} {...(named ? { role: "img", "aria-label": name, title: name } : {})} className={`${label} ${look}`}>
          {text}
        </span>
      );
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
