import { z } from "zod";
import { ThreadModelRefSchema } from "../commands/commands.js";
import { LoopBlockSchema } from "./work-writes.js";
import { LoopDraftBodySchema, LoopDraftResponseSchema, WolfLoopDraftBodySchema } from "./loop-draft.js";

/** `model` is what actually ran; `fallbackFrom` is the loop's pick that could not be used, present only on a fallback. */
const runModels = { model: ThreadModelRefSchema.optional(), fallbackFrom: ThreadModelRefSchema.optional() };

/** One run of a loop (API contract of the loops engine; the console reads it from GET /v1/loops and the loop.run.* events). */
export const LoopRunSchema = z
  .object({
    runId: z.string().min(1),
    threadId: z.string().min(1).optional(),
    wolf: z.string().min(1),
    status: z.enum(["running", "waiting", "ok", "failed", "skipped"]),
    reason: z.enum(["busy", "offline"]).optional(),
    startedAt: z.string().datetime({ offset: true }).optional(),
    endedAt: z.string().datetime({ offset: true }).optional(),
    dropsAt: z.string().datetime({ offset: true }).optional(),
    summary: z.string().max(140).optional(),
    ...runModels,
  })
  .strict();
export type LoopRun = z.infer<typeof LoopRunSchema>;

/** wolfd -> hub: how a run ended. */
export const LoopRunResultBodySchema = z
  .object({ status: z.enum(["ok", "failed"]), summary: z.string().max(140), needsYou: z.string().max(140).optional(), ...runModels })
  .strict();
export type LoopRunResultBody = z.infer<typeof LoopRunResultBodySchema>;

/** One loop as the Loops view lists it (GET /v1/loops). */
export const LoopListItemSchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    domain: z.string().min(1),
    wolf: z.string().nullable(),
    loop: LoopBlockSchema,
    capMinutes: z.number().int(),
    prompt: z.string(),
    nextRunAt: z.string().datetime({ offset: true }).nullable(),
    current: LoopRunSchema.optional(),
    runs7d: z.object({ ok: z.number().int(), failed: z.number().int(), skipped: z.number().int() }).strict(),
  })
  .strict();
export type LoopListItem = z.infer<typeof LoopListItemSchema>;

/** GET /v1/loops: the owner's time zone (schedules are read in it) and the loops. */
export const LoopsResponseSchema = z.object({ timezone: z.string(), items: z.array(LoopListItemSchema), next: z.string().nullable() }).strict();
export type LoopsResponse = z.infer<typeof LoopsResponseSchema>;
/** Body of the wolfd route workerd's loop.run command lands on. */
export const WolfLoopRunBodySchema = z
  .object({ workId: z.string().min(1).max(100), runId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), whenBusy: z.enum(["parallel", "wait"]) })
  .strict();
/** wolfd's answer: the run started in its own thread, or why not (the loop.run reply data). */
export const WolfLoopRunResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("started"), threadId: z.string(), ...runModels }),
  z.object({ status: z.literal("busy") }),
  z.object({ status: z.literal("already_running") }),
  z.object({ status: z.literal("unavailable"), reason: z.string() }),
]);
export type WolfLoopRunResponse = z.infer<typeof WolfLoopRunResponseSchema>;

export const LoopAttentionClearResponseSchema = z.object({ cleared: z.boolean() });

/** The loop routes of the work API (work-wolfpack-lTlf2Is, work-wolfpack-kb6NIjj), built with the route table's own `r`. */
export const loopRunRoutes = <R>(
  r: (method: "POST", path: string, d: { body?: z.ZodType; response?: z.ZodType; extra?: ["conflict"]; note?: string }) => R,
): R[] => [
  r("POST", "/v1/work/:id/loop/runs/:runId/result", { body: LoopRunResultBodySchema, response: z.object({ ok: z.literal(true) }) }),
  r("POST", "/v1/work/:id/loop/run", { response: LoopRunSchema, extra: ["conflict"], note: "Owner only: run the loop now; the schedule is unchanged." }),
  r("POST", "/v1/loops/draft", {
    body: LoopDraftBodySchema,
    response: LoopDraftResponseSchema,
    extra: ["conflict"],
    note: "Owner only: the wolf drafts a loop's prompt and settings from a description; nothing is saved.",
  }),
  r("POST", "/v1/work/:id/loop/attention/clear", { response: LoopAttentionClearResponseSchema, note: "Owner only: dismiss the loop's needs-you item." }),
];

/** The wolfd routes workerd's loop commands land on (loose rows of the route table; the SDK has no op for them). */
export const LOOP_WOLFD_ROUTES = [
  { path: "/v1/wolves/:name/loops/run", body: WolfLoopRunBodySchema, response: WolfLoopRunResponseSchema },
  { path: "/v1/wolves/:name/loops/draft", body: WolfLoopDraftBodySchema, response: LoopDraftResponseSchema },
] as const;
