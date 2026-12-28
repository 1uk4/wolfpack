import { z } from "zod";
import { ATTACHMENT_MAX_PER_SUBMIT } from "../thread/attachments.js";
import { CardAnswersSchema } from "../cards/card.js";
import { AttachmentRefSchema } from "../thread/detail.js";

// ------------------------------------------------------------- commands

export const WhenBusySchema = z.enum(["steer", "followUp", "reject"]);
export type WhenBusy = z.infer<typeof WhenBusySchema>;

export { ATTACHMENT_IMAGE_TYPES, ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_PER_SUBMIT } from "../thread/attachments.js";

/**
 * `whenBusy` is required on the wire: absent -> invalid_request. SDKs may default it; the wire may not.
 * `attachments` (additive, optional): uploaded files the wolf inlines into the user message; `input` may then be empty.
 */
export const SubmitRequestSchema = z.object({
  threadId: z.string(),
  input: z.string(),
  whenBusy: WhenBusySchema,
  attachments: z.array(AttachmentRefSchema).max(ATTACHMENT_MAX_PER_SUBMIT).optional(),
});
export type SubmitRequest = z.infer<typeof SubmitRequestSchema>;

export const SubmitAckSchema = z.object({
  /** Id of the user message created by this submit. `held`: an agent or system message waiting behind an open question; it is delivered, in order, once the question settles. */
  messageId: z.string(),
  disposition: z.enum(["started", "steered", "queued", "held"]),
});
export type SubmitAck = z.infer<typeof SubmitAckSchema>;

// --- thread focus (F13 task 4): a workspace plus an optional work item ---
/** What a thread works on. `null` fields: no focus. Same shape as the v1 SDK catalogue (`GET /v1/threads/:id/focus`). */
export const ThreadFocusSchema = z.object({ workspace: z.string().nullable(), itemId: z.string().nullable() });
export type ThreadFocus = z.infer<typeof ThreadFocusSchema>;

// --- per-thread model (work-wolfpack-3RNYZis): the model a thread runs on, null = the wolf's default ---
export const ThreadModelRefSchema = z.object({ provider: z.string().min(1), id: z.string().min(1) }).strict();
/** `effective` (the model turns run on) and `fallback` (the stored pick could not run on the wolf's provider, so the tier's model runs) are answers only; both are absent when the wolf does not know its tier models. */
export const ThreadModelSchema = z
  .object({ model: ThreadModelRefSchema.nullable(), effective: ThreadModelRefSchema.optional(), fallback: z.boolean().optional() })
  .strict();
export type ThreadModelRef = z.infer<typeof ThreadModelRefSchema>;
export type ThreadModel = z.infer<typeof ThreadModelSchema>;
/** Set the focus: a workspace, an item (its workspace is then the item's), or both. At least one. */
export const PutThreadFocusBodySchema = z
  .object({ workspace: z.string().min(1).optional(), itemId: z.string().min(1).optional() })
  .refine((b) => b.workspace !== undefined || b.itemId !== undefined, { message: "workspace or itemId is required" });
export type PutThreadFocusBody = z.infer<typeof PutThreadFocusBodySchema>;
// --- end thread focus ---

/**
 * Answer a pending card. The answer is a submission: the card's tool call is resolved with it and the next turn starts
 * (when no sibling card of the same turn is still pending). `answers` must cover every VISIBLE REQUIRED field; optional and showIf-hidden fields may be omitted.
 * Wire: the thread id and `callId` ride the path.
 */
export const AnswerCardRequestSchema = z.object({
  threadId: z.string(),
  callId: z.string(),
  answers: CardAnswersSchema,
  /** The tool the client believes raised the card; wolfd rejects the answer when it differs. Optional for older clients. */
  tool: z.string().max(64).optional(),
});
export type AnswerCardRequest = z.infer<typeof AnswerCardRequestSchema>;

/**
 * Skip a pending card without answering it. The agent is told ("The user skipped your <tool> question (call X)") and,
 * like an answer, the next turn starts once every sibling card of the turn is answered or skipped. Wire: the thread id
 * and `callId` ride the path; there is no body.
 */
export const SkipCardRequestSchema = z.object({ threadId: z.string(), callId: z.string() });
export type SkipCardRequest = z.infer<typeof SkipCardRequestSchema>;

/** Direct answers carry no images: they reach a question only through bindCardText (the draft). */
const NoAttachmentAnswersSchema = CardAnswersSchema.refine((a) => Object.values(a).every((x) => (x as { attachments?: unknown }).attachments === undefined), {
  message: "answers carry no attachments: attach images with bindCardText",
});

/**
 * Save one page of a paged (`ask`) card as a draft ("Next", or leaving a page). `answers` covers the questions of that
 * page; shape only, required questions are checked at submit. `goto` is the page the owner views next (default
 * min(page+1, last)). `stepsKey` (optional) is `stepsKey(card)` of the pages the client saw: a mismatch after an
 * ask_revise is 409. Wire: thread id, `callId` and `page` (0-based) ride the path.
 */
export const SaveCardPageBodySchema = z.object({
  answers: NoAttachmentAnswersSchema,
  goto: z.number().int().min(0).optional(),
  stepsKey: z.string().optional(),
});
export type SaveCardPageBody = z.infer<typeof SaveCardPageBodySchema>;

/**
 * The owner's note on a paged card: text and images, delivered with the answers at submit. Images are upload ids from
 * `uploadAttachment`; they count against the same cap (ATTACHMENT_MAX_PER_SUBMIT) as images bound to questions.
 * An empty note (no text, no images) clears it.
 */
export const CardNoteBodySchema = z.object({
  text: z.string().max(4000).optional(),
  attachments: z.array(z.string()).max(ATTACHMENT_MAX_PER_SUBMIT).optional(),
});
export type CardNoteBody = z.infer<typeof CardNoteBodySchema>;

/**
 * Submit a paged card: ONE tool result with every page's saved answers (plus `answers` for the page on screen) and
 * the note. Wire: thread id and `callId` ride the path.
 */
export const SubmitCardBodySchema = z.object({
  answers: NoAttachmentAnswersSchema.optional(),
  note: CardNoteBodySchema.optional(),
  stepsKey: z.string().optional(),
  /** The tool the client believes raised the card; wolfd rejects the submit when it differs. Optional for older clients. */
  tool: z.string().max(64).optional(),
});
export type SubmitCardBody = z.infer<typeof SubmitCardBodySchema>;

/**
 * Bind typed text to one question of the current page ("answering Q2"): it is that question's free-text / Other
 * answer held as a draft, NOT a chat message, so it supersedes nothing. Wire: thread id, `callId`, `qid` ride the path.
 */
export const BIND_TEXT_MAX = 4000;
export const BindCardTextBodySchema = z
  .object({
    text: z.string().max(BIND_TEXT_MAX).optional(),
    /** Ids from `uploadAttachment` on this thread (same rules as `SubmitRequest.attachments`: at most ATTACHMENT_MAX_PER_SUBMIT). */
    attachments: z.array(z.string()).max(ATTACHMENT_MAX_PER_SUBMIT).optional(),
    /** Multi questions only: the whole picked/custom list, replacing the question's draft (`text` is ignored). Images stay unless `attachments` is given. */
    picked: z.array(z.string()).max(50).optional(),
    others: z.array(z.string().max(BIND_TEXT_MAX)).max(50).optional(),
    /** `stepsKey(card)` of the pages the client saw: a mismatch after an ask_revise is a 409. */
    stepsKey: z.string().optional(),
  })
  .refine((b) => (b.text ?? "").trim() !== "" || (b.attachments?.length ?? 0) > 0 || b.others !== undefined, {
    message: "give non-blank text, at least one attachment or a list of custom answers",
  });
export type BindCardTextBody = z.infer<typeof BindCardTextBodySchema>;

/** Ends the running turn; the stream finishes with turn-end (reason "aborted"). */
export const AbortRequestSchema = z.object({ threadId: z.string() });
export type AbortRequest = z.infer<typeof AbortRequestSchema>;
