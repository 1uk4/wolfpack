"use client";
// A single-page ask card: the questions, the choices (single or multi), a text field, Answer and Skip.
// The form lives in this component's state, started once per card: a refetch hands it a new object for the same card
// and must not reset what the reader typed or cleared (the parent keys it by call id).
import { Loader2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { CardAnswers, CardField, PendingCard } from "@wolfpack/protocol";
import { cn } from "../../../shared/ui/cn";
import { Field, Input } from "../../../shared/ui/form";
import { draftAnswers, draftComplete, initialDraft, visibleFields, type CardDraft } from "../model/thread-cards";

export interface CardViewProps {
  pending: PendingCard;
  /** An answer or skip of this card is on the wire. */
  busy: boolean;
  onAnswer(answers: CardAnswers): void;
  onSkip(): void;
}

const CHOICE = "min-h-11 rounded-md border px-3 py-2 text-left text-sm disabled:opacity-50 md:min-h-9";
const choiceTone = (on: boolean): string => (on ? "border-ring bg-accent text-accent-foreground" : "border-input bg-background text-foreground");

function Choice({
  on,
  disabled,
  onClick,
  label,
  description,
}: {
  on: boolean;
  disabled: boolean;
  onClick(): void;
  label: string;
  description?: string;
}): ReactNode {
  return (
    <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick} className={cn(CHOICE, choiceTone(on))}>
      <span className="block font-medium">{label}</span>
      {description ? <span className="block text-xs text-muted-foreground">{description}</span> : null}
    </button>
  );
}

export function FieldInput({
  field,
  draft,
  setDraft,
  disabled,
}: {
  field: CardField;
  draft: CardDraft;
  setDraft(next: CardDraft): void;
  disabled: boolean;
}): ReactNode {
  const set = (a: CardDraft[string]) => setDraft({ ...draft, [field.id]: a });
  const answer = draft[field.id];
  const text = typeof answer?.value === "string" ? answer.value : "";
  if (field.kind === "free-text") {
    return <Input type="text" aria-label={field.label} value={text} disabled={disabled} onChange={(e) => set({ value: e.target.value })} />;
  }
  if (field.kind === "confirm") {
    return (
      <div className="flex gap-2">
        <Choice on={answer?.value === true} disabled={disabled} onClick={() => set({ value: true })} label="Yes" />
        <Choice on={answer?.value === false} disabled={disabled} onClick={() => set({ value: false })} label="No" />
      </div>
    );
  }
  if (field.kind === "single") {
    const isOption = field.options.some((o) => o.value === text);
    return (
      <div className="flex flex-col gap-2">
        {field.options.map((o) => (
          <Choice
            key={o.value}
            on={text === o.value && answer !== undefined && !("other" in answer && answer.other)}
            disabled={disabled}
            onClick={() => set({ value: o.value })}
            label={o.label}
            {...(o.description ? { description: o.description } : {})}
          />
        ))}
        {field.allowOther !== false && (
          <Input
            type="text"
            placeholder="Other…"
            aria-label="Other"
            disabled={disabled}
            value={isOption ? "" : text}
            onChange={(e) => set({ value: e.target.value, other: true })}
          />
        )}
      </div>
    );
  }
  if (field.kind === "multi") {
    const picked = Array.isArray(answer?.value) ? answer.value : [];
    const toggle = (v: string) => set({ value: picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v] });
    return (
      <div className="flex flex-col gap-2">
        {field.options.map((o) => (
          <Choice
            key={o.value}
            on={picked.includes(o.value)}
            disabled={disabled}
            onClick={() => toggle(o.value)}
            label={o.label}
            {...(o.description ? { description: o.description } : {})}
          />
        ))}
      </div>
    );
  }
  return null;
}

export function AskCardSimple({ pending, busy, onAnswer, onSkip }: CardViewProps): ReactNode {
  const { card } = pending;
  const [draft, setDraft] = useState<CardDraft>(() => initialDraft(card, pending.heldAnswer));
  const complete = draftComplete(card, draft);
  const submit = () => {
    if (!busy && complete) onAnswer(draftAnswers(card, draft));
  };
  const held = pending.heldAnswer
    ? "Your answer is held until the other cards are answered. You can still change it."
    : pending.heldSkip
      ? "Your skip is held until the other cards are answered. You can still answer."
      : null;
  return (
    <form
      aria-label={card.title ?? "Question"}
      className="flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {card.title ? <p className="font-medium">{card.title}</p> : null}
      {visibleFields(card, draft).map((f) => (
        <Field key={f.id} label={f.label} {...(f.description ? { hint: f.description } : {})}>
          <FieldInput field={f} draft={draft} setDraft={setDraft} disabled={busy} />
        </Field>
      ))}
      {held ? (
        <p role="status" className="text-xs text-muted-foreground">
          {held}
        </p>
      ) : null}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={submit}
          disabled={busy || !complete}
          className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50 md:min-h-9"
        >
          {busy ? <Loader2 data-testid="busy-spinner" aria-hidden className="size-4 animate-spin" /> : null}Answer
        </button>
        <button type="button" disabled={busy} onClick={onSkip} className="min-h-11 rounded-md border border-input px-4 text-sm disabled:opacity-50 md:min-h-9">
          Skip
        </button>
      </div>
    </form>
  );
}
