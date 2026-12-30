/**
 * "Ask the owner first" (work-wolfpack-dCaccnd): one tool call that waits for the owner. The approval is for exactly the action below;
 * results of the call never reach the hub.
 */
import { z } from "zod";
import { ConnectionIdSchema, ConnectionKindSchema, DefinitionHashSchema, ServiceOriginSchema, ToolNameSchema } from "./connections.js";

export const TOOL_ASK_EXPIRY_MS = 24 * 60 * 60_000;
/** Open (pending, approved or sending) asks per wolf. */
export const TOOL_ASKS_OPEN_MAX = 10;
export const TOOL_ASK_ARGS_MAX_BYTES = 16 * 1024;
/** Above this many characters of arguments the chat card offers "Review" instead of "Allow once". */
export const TOOL_ASK_CARD_ARGS_MAX = 600;
export const TOOL_ASK_DECLINED_REFUSAL_MS = 60 * 60_000;
export const TOOL_ASKS_FINISHED_KEPT = 100;
export const TOOL_ASKS_LISTED_MS = 72 * 60 * 60_000;
/** A `sending` ask with no result after this long shows as `unknown`; a late result may replace it. */
export const TOOL_ASK_SENDING_UNKNOWN_MS = 10 * 60_000;
export const TOOL_ASK_SUMMARY_MAX = 20_000;
export const TOOL_ASK_REASON_MAX = 400;

function sortedJson(value: unknown): string {
  if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("a number is not finite");
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : sortedJson(v))).join(",")}]`;
  if (value === null || typeof value !== "object") {
    const text = JSON.stringify(value) as string | undefined;
    if (text === undefined) throw new TypeError("not a JSON value");
    return text;
  }
  const fields = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${fields.map(([k, v]) => `${JSON.stringify(k)}:${sortedJson(v)}`).join(",")}}`;
}
/** The one text form of a call's arguments: object keys sorted, no spaces. Throws on a value JSON cannot carry. */
export const canonicalArgsJson = (args: unknown): string => sortedJson(args);

const isCanonical = (text: string): boolean => {
  try {
    return canonicalArgsJson(JSON.parse(text)) === text;
  } catch {
    return false;
  }
};
export const ToolAskArgsJsonSchema = z
  .string()
  .refine((s) => new TextEncoder().encode(s).length <= TOOL_ASK_ARGS_MAX_BYTES, { message: "the arguments are too large", abort: true })
  .refine(isCanonical, "must be canonical JSON");

export const ToolAskPreconditionSchema = z.strictObject({ eventId: z.string().min(1).max(1024), etag: z.string().min(1).max(1024) });

/** The bound action. Every field is covered by the digest. */
export const ToolAskActionSchema = z.strictObject({
  wolf: z.string().min(1),
  connectionId: ConnectionIdSchema,
  service: ConnectionKindSchema,
  origin: ServiceOriginSchema,
  tool: ToolNameSchema,
  definitionHash: DefinitionHashSchema,
  /** Opaque. Changes on a new key or a new sign-in, not on a token renewal. */
  credentialGeneration: z.string().min(1).max(128),
  argsJson: ToolAskArgsJsonSchema,
  /** Wolfpack's own text, never the service's. Shown above the arguments, not in place of them. */
  summary: z.string().max(TOOL_ASK_SUMMARY_MAX),
  precondition: ToolAskPreconditionSchema.optional(),
  /** The service will email the guests. */
  emailGuests: z.boolean(),
});
export type ToolAskAction = z.infer<typeof ToolAskActionSchema>;

/** What a device that is not the owner's gets: none of the text that carries the call's content. */
export const HiddenToolAskActionSchema = z.strictObject({
  ...ToolAskActionSchema.omit({ argsJson: true, summary: true, precondition: true }).shape,
  argsHidden: z.literal(true),
});
export type HiddenToolAskAction = z.infer<typeof HiddenToolAskActionSchema>;

/** The object whose canonical hash is the digest: hub and wolfd both hash exactly this (`definitionHash` in `@wolfpack/gateway`). */
export function toolAskDigestInput(a: ToolAskAction): Record<keyof ToolAskAction, unknown> {
  return {
    wolf: a.wolf,
    connectionId: a.connectionId,
    service: a.service,
    origin: a.origin,
    tool: a.tool,
    definitionHash: a.definitionHash,
    credentialGeneration: a.credentialGeneration,
    argsJson: a.argsJson,
    summary: a.summary,
    precondition: a.precondition && { eventId: a.precondition.eventId, etag: a.precondition.etag },
    emailGuests: a.emailGuests,
  };
}

export const ToolAskIdSchema = z.string().regex(/^ask-[A-Za-z0-9-]{1,64}$/);
export const ToolAskDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
/** Chosen by wolfd and saved before it claims; the same attempt may claim again. */
export const ToolAskAttemptSchema = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

export const TOOL_ASK_STATES = ["pending", "approved", "sending", "done", "not_sent", "unknown", "declined", "expired", "void"] as const;
export const ToolAskStateSchema = z.enum(TOOL_ASK_STATES);
export type ToolAskState = z.infer<typeof ToolAskStateSchema>;

const time = z.iso.datetime({ offset: true });
export const ToolAskSchema = z.strictObject({
  id: ToolAskIdSchema,
  action: ToolAskActionSchema,
  digest: ToolAskDigestSchema,
  /** The thread that asked; not part of the digest. */
  thread: z.string().min(1).max(200).optional(),
  state: ToolAskStateSchema,
  filedAt: time,
  expiresAt: time,
  decidedAt: time.optional(),
  finishedAt: time.optional(),
  reason: z.string().max(TOOL_ASK_REASON_MAX).optional(),
  /** The attempt that claimed it. */
  attempt: ToolAskAttemptSchema.optional(),
  /** `done` only: the service answered with an error. */
  serviceError: z.boolean().optional(),
});
export type ToolAsk = z.infer<typeof ToolAskSchema>;
export const HiddenToolAskSchema = ToolAskSchema.omit({ digest: true, attempt: true }).extend({ action: HiddenToolAskActionSchema });

/** Filing the same digest while one is open answers with that one. */
export const FileToolAskBodySchema = z.strictObject({ action: ToolAskActionSchema, digest: ToolAskDigestSchema, thread: ToolAskSchema.shape.thread });
export type FileToolAskBody = z.infer<typeof FileToolAskBodySchema>;

export const ToolAskResponseSchema = z.strictObject({ ask: ToolAskSchema });
export type ToolAskResponse = z.infer<typeof ToolAskResponseSchema>;
/** The wolf's open asks, those finished in the last 72 hours, and every `unknown` the hub set itself. */
export const ListToolAsksResponseSchema = z.strictObject({ asks: z.array(ToolAskSchema) });
export type ListToolAsksResponse = z.infer<typeof ListToolAsksResponseSchema>;

export const ClaimToolAskBodySchema = z.strictObject({ attempt: ToolAskAttemptSchema, digest: ToolAskDigestSchema });
export type ClaimToolAskBody = z.infer<typeof ClaimToolAskBodySchema>;

const reason = ToolAskSchema.shape.reason;
export const ToolAskResultBodySchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("done"), attempt: ToolAskAttemptSchema, serviceError: z.boolean() }),
  z.strictObject({ state: z.literal("not_sent"), attempt: ToolAskAttemptSchema, reason }),
  z.strictObject({ state: z.literal("unknown"), attempt: ToolAskAttemptSchema, reason }),
]);
export type ToolAskResultBody = z.infer<typeof ToolAskResultBodySchema>;
