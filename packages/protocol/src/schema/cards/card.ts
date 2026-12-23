import { z } from "zod";
import {
  ConfirmFieldSchema,
  FreeTextFieldSchema,
  MultiFieldSchema,
  SingleFieldSchema,
  SliderFieldSchema,
  answerSchemaOf,
  cardKind,
  fieldSchemaOf,
  type AnyField,
  type ConfirmFieldAnswer,
  type FieldShowIf,
  type MultiFieldAnswer,
  type SliderFieldAnswer,
  type TextFieldAnswer,
} from "./kinds/index.js";
export * from "./kinds/index.js";

// ---------------------------------------------------------------- cards

/**
 * Interaction cards: a wolf's question to the operator, raised by a tool (the model-facing `ask` or a
 * tool such as `task_done`). A card holds one or more fields (question / options / free text). Additive: no version bump.
 *
 * Field kinds: `free-text`, `single`, `multi` (checkboxes, answer string[]) and `confirm` (yes/no, answer boolean).
 * `default` only pre-selects in the UI, it is never auto-submitted (cards wait indefinitely; there is no timeout).
 *
 * Each kind is a module in `card-kinds/` (field schema + answer schema, one registry); the field union dispatches
 * through that registry at parse time, so a kind added with `registerCardKind` parses everywhere.
 * The static types below cover the four built-in kinds only: a registered kind parses and validates at runtime but is
 * not part of these unions.
 */
export type CardField =
  | z.infer<typeof FreeTextFieldSchema>
  | z.infer<typeof SingleFieldSchema>
  | z.infer<typeof MultiFieldSchema>
  | z.infer<typeof ConfirmFieldSchema>
  | z.infer<typeof SliderFieldSchema>;
export const CardFieldSchema = fieldSchemaOf() as unknown as z.ZodType<CardField>;
/** Kind names of the built-in fields only (see CardField). */
export type CardFieldKind = CardField["kind"];

export const CardStepSchema = z.object({
  title: z.string().optional(),
  /** Field ids shown on this step, in order. */
  fields: z.array(z.string().min(1)).min(1),
});
export type CardStep = z.infer<typeof CardStepSchema>;

/** Why a field's showIf cannot work against its controller (undefined = fine). Shared with the ask builder. */
export function showIfProblem(f: { id: string; showIf?: FieldShowIf }, fields: readonly CardField[]): string | undefined {
  const s = f.showIf;
  if (!s) return undefined;
  const ctl = fields.find((x) => x.id === s.field);
  if (!ctl || ctl.id === f.id) return `showIf.field "${s.field}" is not another field of this card`;
  const check = cardKind(ctl.kind)?.checkShowIfController;
  if (!check) return `field "${ctl.id}" (${ctl.kind}) cannot control another field`;
  return check(ctl as unknown as AnyField, s);
}

/**
 * LEGACY, read-only: the header of a card raised by the retired `brief` tool. No tool writes it any more; the schema
 * keeps it so old transcripts still parse and render. `context` bullets are short by convention but never rejected for length.
 */
export const CardBriefSchema = z.object({
  headline: z.string().min(1).max(80),
  context: z.array(z.string()).max(5).optional(),
  more: z.string().optional(),
});
export type CardBrief = z.infer<typeof CardBriefSchema>;

export const CardSchema = z
  .object({
    /** Tool that raised it, e.g. `ask` or `task_done`. Keys the console's card renderer. */
    tool: z.string(),
    title: z.string().optional(),
    /** A card needs at least one field. */
    fields: z.array(CardFieldSchema),
    /** Legacy, read-only: the header of a card from the retired `brief` tool. Never written now; only old transcripts carry it. */
    brief: CardBriefSchema.optional(),
    /**
     * Optional stepped presentation: the fields grouped into ordered steps (every field in exactly one step; a step
     * whose fields are all hidden by `showIf` is skipped). The answer is still ONE submission for the whole card.
     * Absent = a single-page form.
     */
    steps: z.array(CardStepSchema).min(1).optional(),
    /**
     * The `ask` tool: `steps` are PAGES and each page is answered on its own (`answerCardPage`); the agent gets the
     * answers after every page and the card stays pending until the last one. Requires `steps`.
     */
    paged: z.boolean().optional(),
    /**
     * Set by the `ask_revise` tool: this card is not raised, it REPLACES the not-yet-answered pages of the paged card
     * raised by that call id (`fields`/`steps` are the replacement pages only).
     */
    revises: z.string().optional(),
    /** Free-form facts the raising tool attaches for the console (task_graduate: the preparing wolf and `via`). Optional; old cards have none. */
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((c) => !c.paged || c.steps !== undefined, { message: "a paged card needs steps (its pages)", path: ["steps"] })
  .refine((c) => c.fields.length >= 1 || c.brief !== undefined, { message: "a card needs at least one field", path: ["fields"] })
  .refine((c) => new Set(c.fields.map((f) => f.id)).size === c.fields.length, { message: "field ids must be unique within a card", path: ["fields"] })
  .refine(
    (c) => {
      const seen = new Set<string>();
      return c.fields.every((f) => {
        const ok = f.showIf === undefined || (seen.has(f.showIf.field) && f.showIf.field !== f.id);
        seen.add(f.id);
        return ok;
      });
    },
    { message: "a field's showIf must reference a field declared before it", path: ["fields"] },
  )
  .refine(
    (c) => {
      // Steps partition the fields in card order (so a dependent field's step is never before its controller's).
      if (!c.steps) return true;
      const ids = c.steps.flatMap((s) => s.fields);
      return ids.length === c.fields.length && ids.every((id, i) => id === c.fields[i].id);
    },
    { message: "steps must list every field exactly once, in the card's field order", path: ["steps"] },
  )
  .refine(
    (c) => {
      // Each page of a paged card is answered and validated alone, so a controller on another page would hide its field forever.
      if (!c.paged || !c.steps) return true;
      const page = new Map(c.steps.flatMap((s, i) => s.fields.map((id) => [id, i] as const)));
      return c.fields.every((f) => f.showIf === undefined || page.get(f.showIf.field) === page.get(f.id));
    },
    {
      message: "a field's showIf controller must be on the same page as the field: put the question and the one it depends on on the same page",
      path: ["steps"],
    },
  )
  .refine((c) => c.fields.every((f) => showIfProblem(f, c.fields) === undefined), {
    message: "a showIf does not fit its controlling field (confirm: boolean equals; single: option values; other kinds cannot control)",
    path: ["fields"],
  })
  .superRefine((c, ctx) => {
    // Kind-specific rules (defaults within options, min/max, ...) live in each kind's `checkField`.
    for (const f of c.fields) {
      const problem = cardKind(f.kind)?.checkField?.(f as unknown as AnyField);
      if (problem) ctx.addIssue({ code: "custom", message: problem, path: ["fields"] });
    }
  });
export type Card = z.infer<typeof CardSchema>;

/** Whether the answers so far satisfy a field's `showIf` (always true without one). */
export function fieldVisible(field: CardField, answers: Readonly<Record<string, { value: unknown } | undefined>>): boolean {
  const s = field.showIf;
  if (!s) return true;
  const v = answers[s.field]?.value;
  if (s.equals !== undefined) return v === s.equals;
  return typeof v === "string" && (s.oneOf ?? []).includes(v);
}

/**
 * The fields in play for these answers: a field is hidden when its `showIf` fails OR its controlling field is itself
 * hidden (so a chain collapses with its root).
 */
export function visibleFields(card: Card, answers: Readonly<Record<string, { value: unknown } | undefined>>): CardField[] {
  const shown = new Set<string>();
  const out: CardField[] = [];
  for (const f of card.fields) {
    if (f.showIf && !shown.has(f.showIf.field)) continue;
    if (!fieldVisible(f, answers)) continue;
    shown.add(f.id);
    out.push(f);
  }
  return out;
}

/**
 * One answered field; the `value` type follows the field kind.
 * - free-text / single: `value` is the text or option value; `other` is true when the operator typed an answer instead
 *   of picking an option (`single` with allowOther).
 * - multi: `value` lists the picked option values plus any custom entries; `other` names the custom entries (a subset
 *   of `value`).
 * - confirm: `value` is true (confirm) or false (reject), with an optional `note`.
 */
export type { TextFieldAnswer, MultiFieldAnswer, ConfirmFieldAnswer, SliderFieldAnswer };
export type CardFieldAnswer = TextFieldAnswer | MultiFieldAnswer | ConfirmFieldAnswer | SliderFieldAnswer;
/** Any registered kind's answer shape (see card-kinds/). */
export const CardFieldAnswerSchema = answerSchemaOf() as unknown as z.ZodType<CardFieldAnswer>;
/** Answers keyed by field id. */
export const CardAnswersSchema = z.record(z.string(), CardFieldAnswerSchema);
export type CardAnswers = z.infer<typeof CardAnswersSchema>;

/**
 * How a card closed: `answered` (the operator submitted answers), `skipped` (the operator dismissed it explicitly; the
 * agent was told), `superseded` (a plain chat message replaced it; the agent was told).
 */
export const CardClosedSchema = z.enum(["answered", "skipped", "superseded"]);
export type CardClosed = z.infer<typeof CardClosedSchema>;

/** A card waiting for the operator. `callId` is the tool call that raised it and identifies it in the answer command. */
export const PendingCardSchema = z.object({
  callId: z.string(),
  threadId: z.string(),
  card: CardSchema,
  /**
   * The answer already given while sibling cards of the same turn still wait (held, not yet submitted). The card is
   * still pending: it can be answered again to change it until the last sibling is answered.
   */
  heldAnswer: CardAnswersSchema.optional(),
  /** The operator skipped this card while sibling cards still wait (held, changeable like a held answer). */
  heldSkip: z.boolean().optional(),
  /**
   * Paged (`ask`) cards, all drafts kept on wolfd until submit: `pageIndex` is the page the owner is viewing,
   * `reached` the furthest page left with Next (never goes down; `ask_revise` cannot touch those pages),
   * `pageAnswers` the saved answers of every page, `draft` text/images bound to questions (any page) and `note` the
   * owner's note for the agent. Nothing reaches the model before submit.
   */
  pageIndex: z.number().int().min(0).optional(),
  reached: z.number().int().min(0).optional(),
  pageAnswers: CardAnswersSchema.optional(),
  draft: CardAnswersSchema.optional(),
  note: z.object({ text: z.string().optional(), attachments: z.array(z.string()).optional() }).optional(),
  /** ISO time the card was raised (the tool call's result time). */
  raisedAt: z.iso.datetime({ offset: true }),
  /**
   * Who asked, for the parent's queued sheet (additive; absent from older servers = the thread itself):
   * `self` (the thread's own ask, label "you"), `subagent` (a child thread's card, label "<agent>: <name>"),
   * `tool` (a tool's confirmation such as crawl_run, label = tool name). `threadId` stays the asker's thread.
   */
  source: z.object({ kind: z.enum(["self", "subagent", "tool"]), label: z.string() }).optional(),
});
export type PendingCard = z.infer<typeof PendingCardSchema>;
