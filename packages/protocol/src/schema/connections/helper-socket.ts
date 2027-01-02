/** A wolf user's own socket to the helper: one JSON request and one JSON reply per line. The socket names the user. */
import { z } from "zod";
import { ServiceOriginSchema, TOOL_DESCRIPTION_MAX } from "./connections.js";
import { DefinitionSchema, ServiceSchema, HelperToolNameSchema } from "./helper.js";
import { ToolAskIdSchema, ToolAskStateSchema } from "./tool-asks.js";

/** Longest request line, newline left out. */
export const HELPER_REQUEST_MAX_BYTES = 64 * 1024;
export const HELPER_RESULT_MAX_CHARS = 100_000;
export const HELPER_TOOLS_PAGE_MAX = 100;
export const HELPER_INPUT_SCHEMA_MAX_BYTES = 256 * 1024;

const thread = z.string().min(1).max(200).optional();
export const HelperRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("status") }),
  z.strictObject({ op: z.literal("list") }),
  /** One service's tools, a page from `from`. With `tool`: that one, with its input schema. */
  z.strictObject({ op: z.literal("tools"), service: ServiceSchema, tool: HelperToolNameSchema.optional(), from: z.number().int().nonnegative().optional() }),
  z.strictObject({ op: z.literal("call"), service: ServiceSchema, tool: HelperToolNameSchema, args: z.unknown() }),
  /** Files a call that waits for the owner; `asked` reads how it went. */
  z.strictObject({ op: z.literal("ask"), service: ServiceSchema, tool: HelperToolNameSchema, args: z.unknown(), thread }),
  z.strictObject({ op: z.literal("asked"), id: ToolAskIdSchema }),
]);
export type HelperRequest = z.infer<typeof HelperRequestSchema>;

const refused = z.strictObject({ ok: z.literal(false), error: z.string().max(400) });
const ModeSchema = z.enum(["off", "ask", "allow"]);

export const HelperListReplySchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    services: z.array(
      z.strictObject({
        service: ServiceSchema,
        /** With `origin` (the address's), what wolfd describes the service by. */
        kind: ServiceSchema,
        origin: ServiceOriginSchema,
        connected: z.boolean(),
        tools: z.array(z.strictObject({ tool: HelperToolNameSchema, mode: ModeSchema })),
      }),
    ),
  }),
  refused,
]);
export type HelperListReply = z.infer<typeof HelperListReplySchema>;

export const HelperToolRecordSchema = z.strictObject({
  tool: HelperToolNameSchema,
  mode: ModeSchema,
  /** It has a rule, but its definition differs now, so it does not run. */
  changed: z.literal(true).optional(),
  definition: DefinitionSchema,
  /** The service's own text: not to be trusted. */
  description: z.string().max(TOOL_DESCRIPTION_MAX),
  inputSchema: z
    .record(z.string(), z.unknown())
    .refine((s) => new TextEncoder().encode(JSON.stringify(s)).length <= HELPER_INPUT_SCHEMA_MAX_BYTES)
    .optional(),
});
export const HelperToolsReplySchema = z.union([
  z.strictObject({ ok: z.literal(true), tools: z.array(HelperToolRecordSchema).max(HELPER_TOOLS_PAGE_MAX), next: z.number().int().positive().optional() }),
  refused,
]);
export type HelperToolsReply = z.infer<typeof HelperToolsReplySchema>;

/** The service's answer, the key already taken out. */
export const HelperResultSchema = z.strictObject({ text: z.string().max(HELPER_RESULT_MAX_CHARS), isError: z.boolean(), truncated: z.boolean() });
/** `unsure`: the call may or may not have gone out. It is never tried again by itself. */
const unsure = z.strictObject({ ok: z.literal(false), unsure: z.literal(true), error: z.string().max(400) });
export const HelperCallReplySchema = z.union([z.strictObject({ ok: z.literal(true), result: HelperResultSchema }), unsure, refused]);
export type HelperCallReply = z.infer<typeof HelperCallReplySchema>;

/** The refusal of `asked` for an id the helper does not hold for this user: there is nothing more to poll for. */
export const HELPER_NO_SUCH_ASK = "no such ask";

const askReply = z.strictObject({
  ok: z.literal(true),
  id: ToolAskIdSchema,
  state: ToolAskStateSchema,
  result: HelperResultSchema.optional(),
  /** `done` only: the service answered with an error. Kept after `result` is dropped. */
  serviceError: z.boolean().optional(),
});
/** For `ask` and `asked`. `state: "unknown"` means it may or may not have gone out; `result` comes with `done`. */
export const HelperAskReplySchema = z.union([
  askReply.refine((r) => r.serviceError === undefined || r.state === "done", "serviceError comes with done only"),
  refused,
]);
export type HelperAskReply = z.infer<typeof HelperAskReplySchema>;
