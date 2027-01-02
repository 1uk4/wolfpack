"use client";
// The transcript's compact record of a paged ask (TH-01.25, TH-11.23): one "Q → A" line per question under a header saying how the set ended.
// Skipped and replaced questions are marked; each question's context and diagram expand on demand. Remote images never load from a context.
import { useState, type ReactNode } from "react";
import { Check, ChevronDown, CircleDashed, MessageSquareReply, SkipForward } from "lucide-react";
import { askRecord, plainAnswer, type AskRecordItem, type Card, type CardAnswers, type CardClosed } from "@wolfpack/protocol";
import { cn } from "../../../../shared/ui/cn";
import { MessageResponse } from "../../../../shared/ui/message";
import { escapeRawHtml } from "../../../../shared/ui/markdown/escape-html";
import { imagesOf, withImages } from "../../model/ask-images";

export interface AskRecordProps {
  callId: string;
  card: Card;
  /** How the set ended; absent while it is still open. */
  closed?: CardClosed;
  dismissed?: boolean;
  /** The last page's answers (set with `closed: "answered"`); merged over the earlier pages' answers. */
  answer?: CardAnswers;
  pageAnswers?: CardAnswers;
  pagesDone?: number;
  /** The note that went with the submit. */
  note?: { text?: string; attachments?: string[] };
  /** URL of an attached image of the thread (the note's thumbnails). */
  attachmentUrl?(id: string): string;
  /** Text typed for the open page and never submitted. */
  draft?: CardAnswers;
  pending: boolean;
  withdrawn?: boolean;
  /** URL of a question's diagram: always the console's relay, never built from the id by the renderer. */
  diagramUrl(diagramId: string): string;
}

const BADGE_ICON = { answered: Check, skipped: SkipForward, superseded: MessageSquareReply, open: CircleDashed } as const;
const BADGE_TEXT = { answered: "answered", skipped: "skipped", superseded: "replaced", open: "open" } as const;
const HEADER = {
  answered: "Questions answered",
  skipped: "Questions skipped",
  superseded: "Questions replaced by your message",
  open: "Questions open",
} as const;
const NO_IMAGES = ["img"] as const;

function Diagram({ src }: { src: string }): ReactNode {
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <div data-testid="ask-record-diagram-missing" className="rounded-xl border border-dashed px-2 py-3 text-xs text-muted-foreground">
        Diagram not available
      </div>
    );
  // oxlint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" className="max-h-64 max-w-full rounded-xl border" onError={() => setFailed(true)} />;
}

/** plainAnswer with the picked options' LABELS (what the owner saw), not their values; typed Other text stays as typed. */
function labelled(field: Card["fields"][number], a: NonNullable<AskRecordItem["answer"]>): NonNullable<AskRecordItem["answer"]> {
  const options = (field as { options?: { label: string; value: string }[] }).options;
  const v = (a as { value: unknown }).value;
  if (!options) return a;
  const name = (x: unknown): unknown => options.find((o) => o.value === x)?.label ?? x;
  if (Array.isArray(v))
    return { ...a, value: v.map(name), ...(Array.isArray((a as { other?: unknown }).other) ? { other: (a as { other: string[] }).other } : {}) } as typeof a;
  if (typeof v === "string" && (a as { other?: boolean }).other !== true) return { ...a, value: name(v) } as typeof a;
  return a;
}

function Line({ item, card, diagramUrl }: { item: AskRecordItem; card: Card; diagramUrl(id: string): string }): ReactNode {
  const [open, setOpen] = useState(false);
  const field = card.fields.find((f) => f.id === item.id);
  if (!field) return null;
  const detail = item.context !== undefined || item.diagram !== undefined;
  const imgs = imagesOf(item.answer).length;
  const imgNote = imgs > 0 ? `${imgs} image${imgs === 1 ? "" : "s"}` : "";
  const text = item.state === "answered" ? plainAnswer(field, labelled(field, withImages(item.answer!, []) as NonNullable<typeof item.answer>)) : item.state;
  const answer = imgNote ? (text === "" ? imgNote : `${text} · ${imgNote}`) : text;
  return (
    <li data-testid="ask-record-line" data-state={item.state} className="py-2 first:pt-0 last:pb-0">
      <div className="flex items-start gap-2">
        <span data-testid="ask-record-text" className="flex min-w-0 flex-1 flex-col gap-0.5 [overflow-wrap:anywhere]">
          <span className="text-xs text-muted-foreground">{item.ask}</span>{" "}
          <span className={cn("text-sm", item.state === "answered" ? "font-medium text-foreground" : "text-muted-foreground")}>
            <span aria-hidden className="mr-1.5 text-muted-foreground">
              →
            </span>{" "}
            {answer}
            {item.draft && <span className="ml-1 text-xs italic text-muted-foreground"> typed, not sent</span>}
          </span>
        </span>
        {detail && (
          <button
            type="button"
            data-testid="ask-record-expand"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="flex min-h-11 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring md:min-h-7"
          >
            {open ? "Hide" : "Context"}
            <ChevronDown aria-hidden className={cn("size-3 transition-transform motion-reduce:transition-none", open && "rotate-180")} />
          </button>
        )}
      </div>
      {open && (
        <div className="mt-1 flex flex-col gap-2 border-l-2 border-l-(color:--thread-accent)/40 pl-3 text-xs text-muted-foreground">
          {item.context !== undefined && <MessageResponse disallowedElements={NO_IMAGES}>{escapeRawHtml(item.context)}</MessageResponse>}
          {item.diagram !== undefined && <Diagram src={diagramUrl(item.diagram)} />}
        </div>
      )}
    </li>
  );
}

export function AskRecord({
  card,
  closed,
  dismissed,
  answer,
  pageAnswers,
  pagesDone = 0,
  note,
  attachmentUrl,
  draft,
  diagramUrl,
  withdrawn,
}: AskRecordProps): ReactNode {
  const how = closed ?? (answer ? "answered" : dismissed ? "superseded" : undefined);
  const answers = answer || pageAnswers ? { ...pageAnswers, ...answer } : undefined;
  const rec = askRecord(card, answers, how === "answered" ? (card.steps?.length ?? 1) : pagesDone, how === "skipped" ? undefined : how, draft);
  const state = how === "skipped" ? "skipped" : how === "answered" || how === "superseded" ? how : "open";
  const Icon = BADGE_ICON[state];
  return (
    <div
      data-testid="ask-record"
      data-closed={state}
      className="rounded-xl border border-l-2 border-l-(color:--thread-accent) bg-card p-3 text-sm text-card-foreground shadow-sm"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div data-testid="ask-record-header" className="min-w-0 truncate text-xs font-medium uppercase tracking-wider text-muted-foreground">
          {withdrawn ? "Questions withdrawn by the wolf" : HEADER[state]}
        </div>
        <span
          aria-hidden
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] uppercase tracking-wider",
            state === "answered" ? "bg-primary/10 text-primary" : "bg-accent text-muted-foreground",
          )}
        >
          <Icon className="size-3" />
          {withdrawn ? "withdrawn" : BADGE_TEXT[state]}
        </span>
      </div>
      <ul className="list-none divide-y divide-border/60">
        {rec.items.map((i) => (
          <Line key={i.id} item={i} card={card} diagramUrl={diagramUrl} />
        ))}
      </ul>
      {note && ((note.text ?? "") !== "" || (note.attachments?.length ?? 0) > 0) && (
        <div data-testid="ask-record-note" className="mt-2 border-t border-border/60 pt-2 [overflow-wrap:anywhere]">
          <div className="text-xs text-muted-foreground">Note</div>
          {note.text ? <p className="mt-0.5 whitespace-pre-wrap text-sm text-foreground">{note.text}</p> : null}
          {attachmentUrl && (note.attachments?.length ?? 0) > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {/* oxlint-disable-next-line @next/next/no-img-element */}
              {note.attachments!.map((id) => (
                <img key={id} src={attachmentUrl(id)} alt="" className="size-14 rounded-md border object-cover" />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
