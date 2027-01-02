"use client";
import type { ReactNode } from "react";
import type { ToolAsk, HiddenToolAskAction, ToolAskAction, ToolCallApprovalRequest } from "@wolfpack/protocol";
import { argsParts, hasNonAscii } from "./args-text";
import { visible, visibleEscaped } from "./visible-text";

export type AskAction = ToolAskAction | HiddenToolAskAction;
type AskConnection = ToolCallApprovalRequest["connection"];
export type ShownAsk = Omit<ToolAsk, "action" | "digest"> & { action: AskAction; connection?: AskConnection; helperUser?: string | undefined };

const GOOGLE_HOSTS = new Set([
  "www.googleapis.com",
  "calendar.googleapis.com",
  "calendarmcp.googleapis.com",
  "gmail.googleapis.com",
  "gmailmcp.googleapis.com",
  "drive.googleapis.com",
  "drivemcp.googleapis.com",
]);
const isGoogle = (origin: string): boolean => GOOGLE_HOSTS.has(new URL(origin).hostname);
function serviceName({ service, origin }: AskAction): string {
  if (service === "posthog") return "PostHog";
  return isGoogle(origin) ? "Google" : new URL(origin).host;
}

const hasPunycode = (origin: string): boolean => new URL(origin).hostname.split(".").some((l) => l.startsWith("xn--"));

function Fact({ name, children }: { name: string; children: ReactNode }): ReactNode {
  return (
    <div className="flex gap-2">
      <dt className="w-20 shrink-0 text-muted-foreground">{name}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

interface ToolActionProps {
  action: AskAction;
  connection?: AskConnection;
  helperUser?: string | undefined;
  args?: boolean;
  id: string;
}

export function ToolAction({ action, connection, helperUser, args = true, id }: ToolActionProps): ReactNode {
  const hidden = "argsHidden" in action ? null : action;
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      {hidden?.summary ? (
        <div>
          <p className="text-xs text-muted-foreground">Wolfpack's summary</p>
          <p id={`${id}-summary`} className="whitespace-pre-wrap text-base [overflow-wrap:anywhere]">
            <bdi>
              {hidden.summary
                .split("\n")
                .map(action.service === "google" ? visibleEscaped : visible)
                .join("\n")}
            </bdi>
          </p>
        </div>
      ) : null}
      {helperUser ? <p className="text-xs">From Linux user {visible(helperUser)}. Wolves on that user share this connection.</p> : null}
      <dl className="flex flex-col gap-0.5 text-xs">
        {helperUser ? null : <Fact name="Wolf">{visible(action.wolf)}</Fact>}
        <Fact name="Service">
          {visible(serviceName(action))} <span className="block text-muted-foreground">{visible(action.origin)}</span>
        </Fact>
        <Fact name="Connection">
          <span data-testid="tool-connection">
            {connection ? <bdi>{visible(connection.name)}</bdi> : visible(action.connectionId)}
            {connection?.sameName ? <span className="text-muted-foreground"> {visible(action.connectionId)}</span> : null}
          </span>
        </Fact>
        <Fact name="Tool">
          <code id={`${id}-tool`}>{visible(action.tool)}</code>
        </Fact>
      </dl>
      {action.emailGuests ? <p className="font-medium">{isGoogle(action.origin) ? "Google" : "The service"} will email the guests.</p> : null}
      {hidden?.precondition ? (
        <p className="text-xs [overflow-wrap:anywhere]">Runs only if the event {visible(hidden.precondition.eventId)} has not changed since the wolf asked.</p>
      ) : null}
      {!hidden ? <p>The arguments are hidden on this device. Only your own devices can see them and allow this.</p> : null}
      {hidden &&
      (hasPunycode(action.origin) ||
        hasNonAscii(
          hidden.argsJson,
          hidden.summary,
          action.tool,
          helperUser ? "" : action.wolf,
          action.origin,
          hidden.precondition?.eventId ?? "",
          connection?.name ?? "",
        )) ? (
        <p role="note" className="text-xs font-medium text-amber-800 dark:text-amber-300">
          Look closely: this has characters beyond plain English ones. Some can look like others.
        </p>
      ) : null}
      {hidden && args ? (
        <div>
          <p className="text-xs text-muted-foreground">Exact arguments</p>
          <pre
            dir="ltr"
            data-testid="tool-args"
            className="rounded-md border border-border bg-background p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {argsParts(hidden.argsJson).map((p, i) => (p.quoted ? <bdi key={i}>{p.text}</bdi> : p.text))}
          </pre>
        </div>
      ) : null}
    </div>
  );
}
