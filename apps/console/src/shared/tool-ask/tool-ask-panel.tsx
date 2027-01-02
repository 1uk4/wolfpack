"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { TOOL_ASK_CARD_ARGS_MAX } from "@wolfpack/protocol";
import { HELPER_NO_SUCH_ASK } from "@wolfpack/protocol/helper-socket";
import { useWritesEnabled } from "../app/app";
import { Button } from "../ui/page";
import { Sheet } from "../ui/sheet";
import { isDemoAsk } from "./demo";
import { useToolAsk, useToolAskDecision } from "../query/tool-asks-hooks";
import { ToolAction, type ShownAsk } from "./tool-action";
import { visible } from "./visible-text";
import { useStillClick } from "./use-still-click";

const when = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const REASON_CODES: Record<string, string> = {
  changed: "the connection or its rules changed",
  "definition-changed": "the tool's definition changed",
};

function reasonText(reason: string): string | undefined {
  if (Object.hasOwn(REASON_CODES, reason)) return REASON_CODES[reason];
  return reason.includes(" ") && reason !== HELPER_NO_SUCH_ASK ? reason : undefined;
}

function stateText(a: ShownAsk): string {
  const reason = a.reason ? reasonText(a.reason) : undefined;
  const because = reason ? ` Reason: ${visible(reason)}` : "";
  switch (a.state) {
    case "pending":
      return `Waiting for your OK. Expires ${when(a.expiresAt)}.`;
    case "approved":
      return a.helperUser ? "Allowed. Waiting for the computer to run it." : "Allowed once. Waiting for the wolf to send it.";
    case "sending":
      return "Sending…";
    case "done":
      return a.serviceError ? "Sent. The service answered with an error." : "Done. It was sent and the service answered.";
    case "not_sent":
      return `Not sent.${because}`;
    case "unknown":
      return `It may or may not have gone out. Check the service first.${because}`;
    case "declined":
      return "Not allowed. Nothing was sent.";
    case "expired":
      return "Expired. Nothing was sent.";
    case "void":
      return `Cancelled. Nothing was sent.${because}`;
  }
}

type PanelProps = { askId: string; compact?: boolean; note?: string | undefined };

export function ToolAskPanel(props: PanelProps): ReactNode {
  return <Panel key={props.askId} {...props} />;
}

function Panel({ askId, compact = false, note }: PanelProps): ReactNode {
  const q = useToolAsk(askId);
  const decision = useToolAskDecision(askId);
  const writes = useWritesEnabled() || isDemoAsk(askId);
  const [review, setReview] = useState(false);
  const [sent, setSent] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef(false);
  const id = useId();
  const box = useRef<HTMLElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const reviewed = useRef(false);
  useEffect(() => {
    if (review) reviewed.current = true;
    else if (reviewed.current) {
      reviewed.current = false;
      if (q.data && q.data.state !== "pending") status.current?.focus();
    }
  }, [review, q.data]);
  const still = useStillClick(q.data?.state === "pending" && !("argsHidden" in q.data.action));
  const ask = q.data;
  if (!ask)
    return (
      <p role="status" className="px-3.5 py-3 text-sm text-muted-foreground">
        {ask === null ? "This request is no longer available." : q.error ? "Could not load this request." : "Loading request…"}
      </p>
    );
  const pending = ask.state === "pending";
  const hidden = "argsHidden" in ask.action;
  const long = "argsJson" in ask.action && ask.action.argsJson.length > TOOL_ASK_CARD_ARGS_MAX;
  const decide = async (allow: boolean) => {
    if (inflight.current) return;
    inflight.current = true;
    setSent(allow);
    setError(null);
    const r = await decision.run({ id: askId, allow });
    if (!r.ok) setError(r.error.code === "machine_offline" ? "Computer offline" : "Could not answer. Try again.");
    setSent(null);
    inflight.current = false;
    const held = document.activeElement;
    const here = box.current;
    if (here && (!held || held === document.body || here.contains(held) || held.contains(here))) status.current?.focus();
  };
  const off = !writes || sent !== null;
  const describedBy = `${id}-tool ${id}-summary`;
  return (
    <section
      ref={box}
      aria-label={`Tool call ${visible(ask.action.tool)}`}
      data-testid="tool-ask"
      className="flex min-w-0 flex-col items-start gap-2 px-3.5 py-3"
    >
      <b className="text-sm">
        {pending ? "Needs your OK" : "Tool call"}
        {note ? <span className="text-xs font-normal"> · {note}</span> : null}
      </b>
      <p
        ref={status}
        tabIndex={-1}
        role="status"
        className={`text-xs ${ask.state === "unknown" ? "font-semibold text-amber-800 dark:text-amber-300" : "text-muted-foreground"}`}
      >
        {pending && still.moved ? "This card just moved. Check it, then press again." : stateText(ask)}
      </p>
      <div className="w-full min-w-0">
        <ToolAction id={id} action={ask.action} connection={ask.connection} helperUser={ask.helperUser} args={!compact || (pending && !long)} />
      </div>
      {compact && pending && long ? <p className="text-xs">The arguments are too long to show here.</p> : null}
      {error && pending ? (
        <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
          {error}
        </p>
      ) : null}
      {pending && !hidden ? (
        <div ref={still.box} className="flex flex-wrap gap-2">
          {compact && long ? (
            <Button describedBy={describedBy} onClick={() => setReview(true)}>
              Review
            </Button>
          ) : (
            <Button describedBy={describedBy} disabled={off} busy={sent === true} onClick={(e) => still.accepts(e) && void decide(true)}>
              Allow once
            </Button>
          )}
          <Button describedBy={describedBy} disabled={off} busy={sent === false} onClick={(e) => still.accepts(e) && void decide(false)}>
            Don't allow
          </Button>
        </div>
      ) : null}
      {review ? (
        <Sheet open title="Review the tool call" onClose={() => setReview(false)}>
          <ToolAskPanel askId={askId} />
        </Sheet>
      ) : null}
    </section>
  );
}
