"use client";
// One question's control in the ask sheet (the old card-fields look: choice rows with an accent check, confirm pills, slider with a value pill,
// a dashed "tap to answer" preview for free text and Other that opens the in-place composer). Props in, answers out; no data access.
import type { ReactNode, SyntheticEvent, KeyboardEvent } from "react";
import { CheckIcon, PencilIcon } from "lucide-react";
import type { CardField, CardFieldAnswer } from "@wolfpack/protocol";
import { cn } from "../../../../shared/ui/cn";
import { Slider } from "../../../../shared/ui/controls";
import { multiParts } from "../../model/ask-fields";

const ACCENT_BG = "bg-(color:--wolf-accent,var(--primary)) text-primary-foreground";
const ACCENT_TINT = "border-thread-accent bg-thread-accent/10";
const FOCUS = "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
const CHOICE = cn(
  "flex w-full items-start gap-2.5 rounded-lg border bg-background/40 px-3 py-2 text-left text-sm transition-colors hover:bg-accent/60 max-md:min-h-11",
  FOCUS,
);
const PREVIEW =
  "w-full cursor-text rounded-lg border border-dashed bg-background/40 py-2 pl-8 pr-3 text-sm placeholder:text-muted-foreground/80 hover:bg-accent/40";

type Loose = { value?: unknown; other?: unknown };
const loose = (a: CardFieldAnswer | undefined): Loose | undefined => a as unknown as Loose | undefined;
const make = (a: Loose): CardFieldAnswer => a as unknown as CardFieldAnswer;
const otherText = (a: CardFieldAnswer | undefined): string | undefined => (loose(a)?.other === true ? String(loose(a)!.value) : undefined);

export interface AskControlProps {
  field: CardField;
  labelId: string;
  qn: string;
  /** A save or submit is in flight: every control is inert. */
  locked?: boolean;
  /** The open inline composer, drawn in place of the field. */
  composer: ReactNode;
  /** Text typed but not sent, and how many images wait with it. */
  unsent?: { text: string; images: number };
  onReply(): void;
  value: CardFieldAnswer | undefined;
  onChange(a: CardFieldAnswer): void;
  onClear(): void;
}

function Check({ on }: { on: boolean }): ReactNode {
  return (
    <span
      aria-hidden
      data-testid="card-indicator"
      data-on={on || undefined}
      className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full transition-opacity", on ? ACCENT_BG : "opacity-0")}
    >
      <CheckIcon className="size-3" strokeWidth={3} />
    </span>
  );
}

export function AskControl({ field, labelId, qn, locked = false, composer, unsent, onReply, value, onChange, onClear }: AskControlProps): ReactNode {
  const stop = (e: SyntheticEvent) => e.stopPropagation();
  // Reply mode starts on click, Enter or Space, never on focus: the composer takes focus, which would trap a keyboard user tabbing through.
  const replyKeys = {
    onClick: locked ? undefined : onReply,
    onKeyDown: (e: KeyboardEvent) => {
      if (locked) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onReply();
      }
    },
  };
  const unsentNote = unsent && (unsent.text.trim() !== "" || unsent.images > 0) && (
    <span data-testid="ask-unsent" className="mt-0.5 block font-ui text-xs text-muted-foreground">
      Unsent{unsent.text.trim() !== "" ? `: ${unsent.text.trim()}` : ""} ({unsent.images} image{unsent.images === 1 ? "" : "s"}). Tap to continue
    </span>
  );
  if (field.kind === "free-text") {
    const v = typeof loose(value)?.value === "string" ? (loose(value)!.value as string) : "";
    if (composer)
      return (
        <div role="presentation" onClick={stop}>
          {composer}
        </div>
      );
    return (
      <div role="presentation" onClick={stop} className="relative">
        <PencilIcon aria-hidden className="pointer-events-none absolute left-2.5 top-3 size-3.5 text-muted-foreground" />
        <textarea
          data-testid="ask-free"
          aria-labelledby={labelId}
          className={cn(PREVIEW, "min-h-20 rounded-lg border bg-background", v !== "" && "border-solid text-foreground", FOCUS)}
          value={v}
          onChange={() => {}}
          readOnly
          disabled={locked}
          {...replyKeys}
          placeholder="Tap to answer"
        />
        {v !== "" && (
          <span data-testid="ask-replace-answer-hint" className="mt-0.5 block font-ui text-xs text-muted-foreground">
            Tap to replace this answer
          </span>
        )}
        {unsentNote}
      </div>
    );
  }
  if (field.kind === "confirm") {
    const v = loose(value)?.value;
    return (
      <div role="presentation" className="contents" onClick={stop}>
        <div className="inline-flex w-full gap-1 rounded-lg border bg-background/40 p-1 sm:w-auto" role="radiogroup" aria-labelledby={labelId}>
          {[true, false].map((b) => (
            <button
              key={String(b)}
              type="button"
              disabled={locked}
              role="radio"
              data-testid="ask-confirm"
              data-value={String(b)}
              aria-checked={v === b}
              onClick={() => (v === b ? onClear() : onChange({ value: b }))}
              className={cn(
                "flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-5 text-sm transition-colors sm:min-h-9 sm:flex-none",
                FOCUS,
                v === b ? cn(ACCENT_TINT, "font-medium text-foreground") : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              {v === b && <CheckIcon aria-hidden className="size-3.5" />}
              {b ? (field.confirmLabel ?? "Yes") : (field.rejectLabel ?? "No")}
            </button>
          ))}
        </div>
      </div>
    );
  }
  if (field.kind === "slider") {
    const touched = loose(value)?.value as number | undefined;
    const shown = touched ?? field.default ?? field.min;
    return (
      <div role="presentation" onClick={stop} data-testid="ask-slider" data-touched={touched !== undefined || undefined}>
        <div className="flex items-center gap-3 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          <span data-testid="ask-slider-min">{field.minLabel ?? field.min}</span>
          <div className="min-w-0 flex-1 [&_[data-slider-head]]:sr-only" data-testid="ask-slider-input">
            <Slider
              label="Answer"
              disabled={locked}
              valueText={touched === undefined ? `${shown} (default)` : String(shown)}
              min={field.min}
              max={field.max}
              step={field.step}
              value={shown}
              onChange={(v) => onChange({ value: v })}
            />
          </div>
          <span data-testid="ask-slider-max">{field.maxLabel ?? field.max}</span>
        </div>
        <div className="mt-2 flex justify-center">
          <span
            data-testid="ask-slider-value"
            className={cn(
              "rounded-full px-2.5 py-0.5 font-ui text-xs tabular-nums",
              touched === undefined ? "bg-accent text-muted-foreground" : cn(ACCENT_BG, "font-medium"),
            )}
          >
            {shown}
          </span>
        </div>
      </div>
    );
  }
  if (field.kind !== "single" && field.kind !== "multi") return null;
  const multi = field.kind === "multi";
  const cur = loose(value);
  const { picked, custom } = multi ? multiParts(value) : { picked: [] as string[], custom: [] as string[] };
  const write = (opts: string[], customs: string[]) =>
    onChange(customs.length === 0 ? make({ value: opts }) : make({ value: [...opts, ...customs], other: customs }));
  const otherAllowed = multi ? field.allowOther === true : field.allowOther !== false;
  const otherPreview = (
    <div className="relative">
      <PencilIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <input
        type="text"
        data-testid="ask-other"
        aria-label={`${qn} Other`}
        className={cn(PREVIEW, "rounded-lg border bg-background", FOCUS, !multi && otherText(value) !== undefined && cn(ACCENT_TINT, "border-solid"))}
        placeholder={multi && custom.length ? "Add another answer" : "Other: tap to answer"}
        value={multi ? "" : (otherText(value) ?? "")}
        onChange={() => {}}
        readOnly
        disabled={locked}
        {...replyKeys}
      />
      {unsentNote}
    </div>
  );
  return (
    <div role="presentation" className="contents" onClick={stop}>
      <div className="flex flex-col gap-1.5 text-sm" role={multi ? "group" : "radiogroup"} aria-labelledby={labelId}>
        {field.options.map((o) => {
          const sel = multi ? picked.includes(o.value) : otherText(value) === undefined && cur?.value === o.value;
          return (
            <button
              key={o.value}
              type="button"
              disabled={locked}
              role={multi ? "checkbox" : "radio"}
              aria-checked={sel}
              data-testid="ask-option"
              data-value={o.value}
              onClick={() =>
                multi ? write(sel ? picked.filter((x) => x !== o.value) : [...picked, o.value], custom) : sel ? onClear() : onChange(make({ value: o.value }))
              }
              className={cn(CHOICE, sel && ACCENT_TINT)}
            >
              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 [overflow-wrap:anywhere]">
                <span className={cn(sel && "font-medium")}>{o.label}</span>
                {o.description && <span className="text-xs text-muted-foreground">{o.description}</span>}
                {o.tradeoff && (
                  <span data-testid="ask-tradeoff" className="text-xs text-muted-foreground">
                    {o.tradeoff}
                  </span>
                )}
              </span>
              <Check on={sel} />
            </button>
          );
        })}
        {custom.map((c) => (
          <button
            key={`custom:${c}`}
            type="button"
            disabled={locked}
            role="checkbox"
            aria-checked
            data-testid="ask-option"
            data-custom="true"
            data-value={c}
            onClick={() =>
              write(
                picked,
                custom.filter((x) => x !== c),
              )
            }
            className={cn(CHOICE, ACCENT_TINT)}
          >
            <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 [overflow-wrap:anywhere]">
              <span className="font-medium">{c}</span>
            </span>
            <Check on />
          </button>
        ))}
        {otherAllowed && (composer || otherPreview)}
      </div>
    </div>
  );
}
