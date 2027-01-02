"use client";
// One row per kind of thing that waits for the owner. A row only draws: the caller holds what was pressed and what came of it.
import { MessageCircleQuestion, Repeat } from "lucide-react";
import type { ReactNode } from "react";
import type { NeedsYouItem } from "@wolfpack/protocol";
import type { ApprovalRow } from "../sdk";
import { OrchestratorMark } from "../shell/sidebar-parts";
import { ageText } from "../shell/needs-you-model";
import { ToolAskPanel } from "../tool-ask/tool-ask-panel";
import { Button, ConfirmButton } from "../ui/page";
import { shortWorkId } from "../ui/work-id";
import { KindBadge } from "./kind-badge";
import { MessageText } from "./message-text";
import type { OpenTarget } from "./open-target";

export interface RowState {
  busy?: "approve" | "reject" | "clear" | undefined;
  outcome?: string | undefined;
  error?: string | undefined;
}

export interface RowProps {
  item: NeedsYouItem;
  state: RowState;
  open: OpenTarget | null;
  off: boolean;
  away?: boolean | undefined;
  onOpen?: (() => void) | undefined;
}

const GREYED = "text-muted-foreground [&_*]:text-muted-foreground";
const OFFLINE = "computer offline";

/** A press records the row's height and the answer area's width, so an answer never pulls the next row or the link under the pointer. */
const holdSize = (row: HTMLElement): void => {
  if (!row.offsetHeight) return;
  row.style.minHeight = `${row.offsetHeight}px`;
  const area = row.querySelector<HTMLElement>("[data-answer]");
  if (area) row.style.setProperty("--held", `${area.offsetWidth}px`);
};

export function Frame({
  leading,
  badge,
  title,
  titleHref,
  detail,
  open,
  onOpen,
  state,
  away,
  children,
}: {
  away?: boolean | undefined;
  leading?: ReactNode;
  badge: ReactNode;
  title: ReactNode;
  titleHref?: string | undefined;
  detail: ReactNode;
  open: OpenTarget | null;
  onOpen?: (() => void) | undefined;
  state: RowState;
  children?: ReactNode;
}): ReactNode {
  const done = !!state.outcome;
  const hold = (e: { currentTarget: HTMLElement }): void => {
    if (!state.busy && !done) holdSize(e.currentTarget);
  };
  const clamped = <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">{title}</span>;
  const outcome = done ? (
    <p role="status" data-testid="row-outcome" className="text-sm text-muted-foreground">
      {state.outcome}
    </p>
  ) : null;
  return (
    <li data-offline={away || undefined} onPointerDownCapture={hold} onClickCapture={hold} className="flex items-start gap-2 px-4 py-2">
      {leading ?? <span aria-hidden data-testid="row-no-checkbox" className="size-11 shrink-0" />}
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
        <div className={`min-w-[min(12rem,100%)] flex-1 ${away ? GREYED : ""}`}>
          <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
            {badge}
            {titleHref ? (
              <a href={titleHref} className="relative -my-3.5 min-w-0 py-3.5 underline underline-offset-2">
                {clamped}
              </a>
            ) : (
              clamped
            )}
          </div>
          <div className="text-xs text-muted-foreground">{detail}</div>
        </div>
        <div
          data-answer
          className={`flex min-h-11 max-w-full flex-wrap items-center gap-2 ${state.busy || done || state.error ? "min-w-[min(var(--held,0px),100%)]" : ""}`}
        >
          {children ? null : outcome}
          {open ? (
            <a href={open.href} onClick={onOpen} className="inline-flex min-h-11 items-center px-1 text-sm underline">
              {open.label}
            </a>
          ) : null}
          {children ? (
            // The outcome shares a cell with the buttons, so a row the hub drops keeps its size too.
            <div className="grid min-w-0 items-center *:min-w-0 *:[grid-area:1/1]">
              <div data-testid="row-actions" inert={done} className={`flex flex-wrap items-center gap-2 ${done ? "invisible" : ""}`}>
                {children}
              </div>
              {done ? <div className="w-0 !min-w-full">{outcome}</div> : null}
            </div>
          ) : null}
        </div>
        {state.error && !state.outcome ? (
          <p role="alert" className="w-full text-xs text-destructive">
            {state.error}
          </p>
        ) : null}
      </div>
    </li>
  );
}

export const Age = ({ at }: { at: string }): ReactNode => <span title={at.slice(0, 16).replace("T", " ")}>{ageText(at, Date.now())}</span>;

export function CardDetail({ item, away }: { item: NeedsYouItem; away?: boolean | undefined }): ReactNode {
  const where = [item.wolf, item.hostTitle ?? item.threadTitle].filter(Boolean).join(" · ");
  return (
    <>
      {where}
      {where ? " · " : ""}
      <Age at={item.raisedAt} />
      {away ? ` · ${OFFLINE}` : ""}
    </>
  );
}

export const CardBadge = (): ReactNode => <MessageCircleQuestion aria-label="Question" role="img" className="size-4 shrink-0 text-muted-foreground" />;

export function CardRow({ item, state, open, away, onOpen, onAnswer }: RowProps & { onAnswer?: (() => void) | undefined }): ReactNode {
  return (
    <Frame
      badge={<CardBadge />}
      title={item.headline}
      detail={<CardDetail item={item} away={away} />}
      state={state}
      away={away}
      open={onAnswer ? null : open}
      onOpen={onOpen}
    >
      {onAnswer ? (
        <Button disabled={away === true} onClick={onAnswer}>
          Answer
        </Button>
      ) : null}
    </Frame>
  );
}

export function LoopRow({ item, state, open, off, away, onOpen, onClear }: RowProps & { onClear: () => void }): ReactNode {
  return (
    <Frame
      badge={<Repeat aria-label="Loop" role="img" className="size-4 shrink-0 text-muted-foreground" />}
      title={item.headline}
      detail={
        <>
          <Age at={item.raisedAt} />
          {away ? ` · ${OFFLINE}` : ""}
        </>
      }
      away={away}
      state={state}
      open={open}
      onOpen={onOpen}
    >
      <Button label={`Clear ${item.headline}`} disabled={off} busy={state.busy === "clear"} onClick={onClear}>
        Clear
      </Button>
    </Frame>
  );
}

interface AnswerProps extends RowProps {
  /** The request as the hub lists it: who asked, the target, a message's text. Absent until it loads. */
  request: ApprovalRow | undefined;
  wolfColor: (wolf: string) => string | undefined;
  picked: boolean;
  onPick: () => void;
  onDecide: (decision: "approve" | "reject") => void;
}

function Answerable({
  title,
  label,
  unread,
  extra,
  titleHref,
  ...p
}: AnswerProps & {
  title: ReactNode;
  label: string;
  titleHref?: string | undefined;
  /** Nothing to approve yet: the text has not loaded. */ unread?: boolean;
  extra?: ReactNode;
}): ReactNode {
  const off = p.off || p.state.busy !== undefined || unread === true;
  const wolf = p.request?.requestedBy.wolf ?? p.item.wolf;
  return (
    <Frame
      leading={
        <label className="inline-flex size-11 shrink-0 items-center justify-center">
          <input
            type="checkbox"
            aria-label={label}
            className="size-5 accent-current"
            checked={p.picked}
            disabled={off || !!p.state.outcome}
            onChange={p.onPick}
          />
        </label>
      }
      badge={<KindBadge kind={p.item.approvalKind ?? p.item.kind} />}
      title={title}
      titleHref={titleHref}
      detail={
        <>
          <span className="flex min-w-0 items-center gap-1.5">
            {wolf ? (
              <span data-testid="request-by" className="flex items-center gap-1">
                <OrchestratorMark hex={p.wolfColor(wolf)} />
                {wolf} ·
              </span>
            ) : null}
            {p.request?.target ? <span>to {p.request.target} ·</span> : null}
            <Age at={p.item.raisedAt} />
            {p.away ? <span>· {OFFLINE}</span> : null}
          </span>
          {extra}
        </>
      }
      state={p.state}
      away={p.away}
      open={p.open}
      onOpen={p.onOpen}
    >
      <Button disabled={off} busy={p.state.busy === "approve"} onClick={() => p.onDecide("approve")}>
        Approve
      </Button>
      <ConfirmButton label="Reject" disabled={off} busy={p.state.busy === "reject"} onConfirm={() => p.onDecide("reject")} />
    </Frame>
  );
}

export function RequestRow(p: AnswerProps & { itemHref?: string | undefined }): ReactNode {
  const id = p.item.workId;
  const title = p.item.title ?? (id ? shortWorkId(id) : p.item.headline);
  return (
    <Answerable
      {...p}
      titleHref={p.itemHref}
      label={`Select request ${id ? shortWorkId(id) : p.item.headline}`}
      title={
        <span data-testid="request-title" title={id}>
          {title}
        </span>
      }
    />
  );
}

export function MessageRow(p: AnswerProps): ReactNode {
  const r = p.request?.kind === "message" ? p.request : undefined;
  return (
    <Answerable
      {...p}
      unread={!r}
      label={r ? `Select message from ${r.from} to ${r.to}` : "Select message"}
      title={r ? `${r.from} → ${r.to}` : p.item.headline}
      extra={r ? <MessageText text={r.text} /> : null}
    />
  );
}

export function ToolCallRow({ askId, away }: { askId: string; away?: boolean | undefined }): ReactNode {
  return (
    <li data-offline={away || undefined} onPointerDownCapture={(e) => holdSize(e.currentTarget)} className="flex items-start gap-2 px-4">
      <span aria-hidden className="size-11 shrink-0" />
      <div className={`min-w-0 flex-1 *:px-0 ${away ? "[&_*:not(button,button_*)]:text-muted-foreground" : ""}`}>
        <ToolAskPanel askId={askId} note={away ? OFFLINE : undefined} />
      </div>
    </li>
  );
}
