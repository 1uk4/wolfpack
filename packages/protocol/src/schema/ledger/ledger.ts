import { z } from "zod";
import { ThreadSummarySchema } from "../thread/summary.js";

// ------------------------------------------------------- subagent ledger

/** Who a ledger entry is from or to: the spawning thread, the child, the operator (typing into the child) or wolfd itself. */
export const LedgerPartySchema = z.enum(["parent", "child", "owner", "system"]);
export type LedgerParty = z.infer<typeof LedgerPartySchema>;
/**
 * `brief` (the spawn), `steer` (a message into a running child), `resume` (a message that restarts a finished or waiting
 * child; an answer to its question is one), `question` (the child asks its parent), `result` (its final answer),
 * `error` (its turn failed), `stop` (it was cancelled).
 */
export const LedgerKindSchema = z.enum(["brief", "steer", "resume", "question", "result", "error", "stop"]);
export type LedgerKind = z.infer<typeof LedgerKindSchema>;
export const LedgerEntrySchema = z.object({
  /** 1-based, per child, in order. */
  id: z.number().int().positive(),
  at: z.iso.datetime({ offset: true }),
  from: LedgerPartySchema,
  to: LedgerPartySchema,
  kind: LedgerKindSchema,
  text: z.string(),
});
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>;
/** GET /v1/threads/:id/ledger. */
export const LedgerResponseSchema = z.object({ entries: z.array(LedgerEntrySchema) });

/**
 * Create a thread. Idempotent for "home": if the wolf already has a home thread it is returned unchanged (never a
 * second one). "feature" opens an ownerless thread bound to the feature `workItemId` (idempotent per feature: asking
 * again returns the existing thread). Subagent threads are created only by spawn, never here.
 */
export const CreateThreadBodyVariantsSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("home") }),
  z.object({
    kind: z.literal("feature"),
    workItemId: z.string().min(1),
    /** Handoff: the brief, submitted as the thread's turn (started when idle, steered into the running turn when busy). Also creates the feature worktree. */
    firstPrompt: z.string().min(1).optional(),
    /** Handoff: the thread that opened this one (the home thread). Recorded on the thread; the first opener stays. */
    openerThreadId: z.string().min(1).max(200).optional(),
  }),
]);
export const CreateThreadRequestSchema = z.intersection(z.object({ wolf: z.string() }), CreateThreadBodyVariantsSchema);
export type CreateThreadRequest = z.infer<typeof CreateThreadRequestSchema>;
/** Response of create thread. */
export const CreateThreadResponseSchema = ThreadSummarySchema;
