"use client";
// Wolf cards answered on the row; one that needs more than a row can show is answered in the chat.
import { useState, type ReactNode } from "react";
import type { Card, NeedsYouItem } from "@wolfpack/protocol";
import { wolfMessageOf } from "../chat-bar/rows/wolf-message";
import { Button, ConfirmButton } from "../ui/page";
import { useHandoffPress } from "./handoff-press";
import { decideMessage, useMessagePresses } from "./message-press";
import { MessageText } from "./message-text";
import { CardBadge, CardDetail, Frame, type RowProps, type RowState } from "./rows";

const CONFIRM_KEYS = new Set(["id", "kind", "label", "description", "confirmLabel", "rejectLabel", "default", "optional"]);

export type RowCardKind = "handoff" | "message" | "graduation" | "confirm";

export function rowCardKind(item: NeedsYouItem): RowCardKind | null {
  const card = item.card as Card | undefined;
  if (item.kind !== "card" || !card || !item.threadId || !item.callId) return null;
  if (card.tool === "thread_open") return "handoff";
  if (card.meta?.["row"] === "message") return "message";
  const [field, ...more] = card.fields;
  if (!field || more.length || (card.steps?.length ?? 1) > 1) return null;
  if (card.tool === "task_graduate") return field.id === "picked" && field.kind === "multi" ? "graduation" : null;
  if (field.id !== "confirm" || field.kind !== "confirm" || card.brief || card.meta) return null;
  // Abandoning a sub-agent's branch deletes work: it is answered in the chat.
  if (field.confirmLabel === "Abandon") return null;
  return Object.keys(field).every((k) => CONFIRM_KEYS.has(k)) ? "confirm" : null;
}

const busyOf = (b: "send" | "decline" | undefined): RowState["busy"] => (b ? (b === "send" ? "approve" : "reject") : undefined);

export function HandoffCardRow({
  item,
  state,
  open,
  off,
  away,
  send,
  reload,
}: RowProps & { send: (yes: boolean) => Promise<unknown>; reload: () => Promise<unknown> }): ReactNode {
  const row = useHandoffPress({ callId: item.callId!, card: item.card as Card, heldAnswer: item.heldAnswer as never }, send, reload);
  const busy = busyOf(row.busy);
  return (
    <Frame
      badge={<CardBadge />}
      title={row.label}
      detail={
        <>
          <CardDetail item={item} away={away} />
          {row.status && !state.outcome ? <p role="status">{row.status}</p> : null}
          {row.body ? <MessageText what="hand-off" text={row.body} /> : null}
        </>
      }
      state={{ busy, outcome: state.outcome, error: row.error }}
      open={open}
      away={away}
    >
      <Button disabled={off || away || !!busy} busy={busy === "approve"} onClick={() => void row.answer(true)}>
        Hand off
      </Button>
      <ConfirmButton label="Decline" disabled={off || away || !!busy} busy={busy === "reject"} onConfirm={() => void row.answer(false)} />
    </Frame>
  );
}

export function WolfMessageCardRow({
  item,
  state,
  open,
  off,
  away,
  send,
}: RowProps & { send: (id: string, action: "send" | "decline") => Promise<{ message: { status: string } }> }): ReactNode {
  const message = wolfMessageOf({ card: item.card as Card });
  const press = useMessagePresses().get(message.id);
  const busy = busyOf(press?.busy);
  const decide = (action: "send" | "decline") => void decideMessage(message.id, action, () => send(message.id, action));
  return (
    <Frame
      badge={<CardBadge />}
      title={`${message.from} → ${message.to}`}
      detail={
        <>
          <CardDetail item={item} away={away} />
          <MessageText text={message.text} />
        </>
      }
      state={{ busy, outcome: press?.outcome ?? (busy ? undefined : state.outcome), error: press?.error }}
      open={open}
      away={away}
    >
      <Button disabled={off || !!busy} busy={busy === "approve"} onClick={() => decide("send")}>
        Send
      </Button>
      <ConfirmButton label="Decline" disabled={off || !!busy} busy={busy === "reject"} onConfirm={() => decide("decline")} />
    </Frame>
  );
}

export function GraduationRow({ item, state, open, off, away, onApprove }: RowProps & { onApprove: (ids: string[]) => void }): ReactNode {
  const field = (item.card as Card).fields[0]!;
  const options = field.kind === "multi" ? field.options : [];
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const picked = options.map((o) => o.value).filter((v) => !unticked.has(v));
  const disabled = off || away === true || !!state.busy;
  return (
    <Frame
      badge={<CardBadge />}
      title={item.headline}
      detail={
        <>
          <CardDetail item={item} away={away} />
          <ul className="text-sm text-foreground">
            {options.map((o) => (
              <li key={o.value}>
                <label className="flex min-h-11 min-w-0 items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-5 shrink-0 accent-current"
                    checked={!unticked.has(o.value)}
                    disabled={disabled || !!state.outcome}
                    onChange={() =>
                      setUnticked((s) => {
                        const n = new Set(s);
                        if (!n.delete(o.value)) n.add(o.value);
                        return n;
                      })
                    }
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {o.label}
                    {o.description ? <span className="block text-xs text-muted-foreground">{o.description}</span> : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      }
      state={state}
      open={open}
      away={away}
    >
      <Button disabled={disabled || picked.length === 0} busy={state.busy === "approve"} onClick={() => onApprove(picked)}>
        Approve
      </Button>
    </Frame>
  );
}

export function ConfirmRow({ item, state, open, off, away, onAnswer }: RowProps & { onAnswer: (yes: boolean, label: string) => void }): ReactNode {
  const card = item.card as Card;
  const field = card.fields[0]!;
  const yes = (field.kind === "confirm" && field.confirmLabel) || "Yes";
  const no = (field.kind === "confirm" && field.rejectLabel) || "No";
  const disabled = off || away === true || !!state.busy;
  return (
    <Frame
      badge={<CardBadge />}
      title={card.title ?? "Confirm"}
      detail={
        <>
          <CardDetail item={item} away={away} />
          <p className="text-sm text-foreground [overflow-wrap:anywhere]">{field.label}</p>
          {field.description ? <MessageText what="detail" text={field.description} /> : null}
        </>
      }
      state={state}
      open={open}
      away={away}
    >
      <Button disabled={disabled} busy={state.busy === "approve"} onClick={() => onAnswer(true, yes)}>
        {yes}
      </Button>
      <ConfirmButton label={no} disabled={disabled} busy={state.busy === "reject"} onConfirm={() => onAnswer(false, no)} />
    </Frame>
  );
}
